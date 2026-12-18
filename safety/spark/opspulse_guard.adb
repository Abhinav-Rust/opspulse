-- =====================================================================
-- OpsPulse Stage 4 KTD -- Formal Safety Kernel
-- SPARK/Ada body for OpsPulse_Guard
--
-- Every subprogram is pure (Global => null), total, and heap-free.
-- All loops carry Loop_Invariant annotations so GNATprove can discharge
-- the zero-overflow and array-index proof obligations.
-- =====================================================================

package body OpsPulse_Guard is
   pragma SPARK_Mode (On);

   -- The five and only five executable SSM documents.
   Allow_1 : constant String := "OpsPulse-RestartService";
   Allow_2 : constant String := "OpsPulse-RotateLogs";
   Allow_3 : constant String := "OpsPulse-FlushCache";
   Allow_4 : constant String := "OpsPulse-ScaleAsgDesiredCapacity";
   Allow_5 : constant String := "OpsPulse-CollectDiagnostics";

   function Is_Space (C : Character) return Boolean is
     (C = ' ' or else C = ASCII.HT)
     with Global => null;

   function Lower (C : Character) return Character is
   begin
      case C is
         when 'A' .. 'Z' =>
            return Character'Val (Character'Pos (C) + 32);
         when others =>
            return C;
      end case;
   end Lower;
   pragma Annotate (GNATprove, Terminating, Lower);

   function Equal_Trimmed_Ignore_Case (A : String; B : String) return Boolean is
      A_Lo : Natural := A'First;
      A_Hi : Natural := A'Last;
      B_Lo : Natural := B'First;
      B_Hi : Natural := B'Last;
   begin
      while A_Lo <= A_Hi and then Is_Space (A (A_Lo)) loop
         pragma Loop_Invariant (A_Lo in A'First .. A'Last + 1);
         A_Lo := A_Lo + 1;
      end loop;

      while A_Hi >= A_Lo and then Is_Space (A (A_Hi)) loop
         pragma Loop_Invariant (A_Hi in A'First - 1 .. A'Last);
         A_Hi := A_Hi - 1;
      end loop;

      while B_Lo <= B_Hi and then Is_Space (B (B_Lo)) loop
         pragma Loop_Invariant (B_Lo in B'First .. B'Last + 1);
         B_Lo := B_Lo + 1;
      end loop;

      while B_Hi >= B_Lo and then Is_Space (B (B_Hi)) loop
         pragma Loop_Invariant (B_Hi in B'First - 1 .. B'Last);
         B_Hi := B_Hi - 1;
      end loop;

      if A_Lo > A_Hi then
         return B_Lo > B_Hi;
      end if;
      if B_Lo > B_Hi then
         return False;
      end if;
      if (A_Hi - A_Lo) /= (B_Hi - B_Lo) then
         return False;
      end if;

      for I in 0 .. A_Hi - A_Lo loop
         pragma Loop_Invariant (A_Lo + I <= A_Hi and then B_Lo + I <= B_Hi);
         if Lower (A (A_Lo + I)) /= Lower (B (B_Lo + I)) then
            return False;
         end if;
      end loop;

      return True;
   end Equal_Trimmed_Ignore_Case;

   function Is_Allowlisted (Name : Document_Name) return Boolean is
      S : String renames Name.Data (1 .. Name.Length);
   begin
      if Name.Length = 0 then
         return False;
      end if;
      return Equal_Trimmed_Ignore_Case (S, Allow_1)
        or else Equal_Trimmed_Ignore_Case (S, Allow_2)
        or else Equal_Trimmed_Ignore_Case (S, Allow_3)
        or else Equal_Trimmed_Ignore_Case (S, Allow_4)
        or else Equal_Trimmed_Ignore_Case (S, Allow_5);
   end Is_Allowlisted;

   function Has_Protected_Tag (Req : Remediation_Request) return Boolean is
   begin
      for I in 1 .. Req.Tag_Count loop
         pragma Loop_Invariant (I <= Req.Tag_Count);
         if Equal_Trimmed_Ignore_Case
              (Req.Tags (I).Key.Data (1 .. Req.Tags (I).Key.Length), "env")
           and then
            Equal_Trimmed_Ignore_Case
              (Req.Tags (I).Value.Data (1 .. Req.Tags (I).Value.Length),
               "prod-locked")
         then
            return True;
         end if;
      end loop;
      return False;
   end Has_Protected_Tag;

   function Blast_Radius_Bps (Target_Count : Natural; Fleet_Size : Natural)
                              return Basis_Points
   is
      Num : constant Natural := Target_Count * 10_000;
      Bps : constant Natural := Num / Fleet_Size;
   begin
      if Bps > 10_000 then
         return 10_000;
      end if;
      return Bps;
   end Blast_Radius_Bps;

   function Validate_Remediation (Req : Remediation_Request) return Verdict is
      Bps : Basis_Points := 0;
   begin
      if Req.Fleet_Size > 0
        and then Req.Target_Count in 1 .. Req.Fleet_Size
        and then Req.Target_Count <= Natural'Last / 10_000
      then
         Bps := Blast_Radius_Bps (Req.Target_Count, Req.Fleet_Size);
      end if;

      if not Document_Ok (Req) then
         return (Allowed => False, Violation => Document_Not_Allowlisted,
                 Blast_Radius_Bps => Bps);
      elsif not Tag_Ok (Req) then
         return (Allowed => False, Violation => Protected_Tag,
                 Blast_Radius_Bps => Bps);
      elsif not Fleet_Ok (Req) then
         return (Allowed => False, Violation => Invalid_Fleet_Size,
                 Blast_Radius_Bps => Bps);
      elsif not Targets_Ok (Req) then
         return (Allowed => False, Violation => Invalid_Targets,
                 Blast_Radius_Bps => Bps);
      elsif not Blast_Ok (Req) then
         return (Allowed => False, Violation => Blast_Radius_Exceeded,
                 Blast_Radius_Bps => Bps);
      elsif not Params_Ok (Req) then
         return (Allowed => False, Violation => Unsafe_Parameter,
                 Blast_Radius_Bps => Bps);
      elsif not Cooldown_Ok (Req) then
         return (Allowed => False, Violation => Cooldown_Active,
                 Blast_Radius_Bps => Bps);
      else
         return (Allowed => True, Violation => No_Violation,
                 Blast_Radius_Bps => Bps);
      end if;
   end Validate_Remediation;

end OpsPulse_Guard;
