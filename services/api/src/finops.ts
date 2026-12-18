/**
 * Read-only FinOps scanner: unattached EBS volumes, idle EC2 instances,
 * and orphaned Elastic IPs. Strictly describe-only — no mutating API calls.
 * Receives an already-built client + module namespace (no static SDK import).
 */
import type { OpsPulseDeps } from './aws.ts';
import type { FinOpsFinding } from './types.ts';

type Ec2Port = OpsPulseDeps['ec2'];

/** Rough on-demand monthly USD estimates (ap-south-1, gp3). */
const EBS_GB_MONTH_USD = 0.08;
const IDLE_INSTANCE_MONTH_USD = 62.4;
const ORPHANED_EIP_MONTH_USD = 3.6;
const IDLE_CPU_PERCENT = 5;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function createEc2Scanner(ec2: any, ec2Mod: any, now: () => Date): Ec2Port {
  return {
    async describeUnattachedVolumes(region: string): Promise<FinOpsFinding[]> {
      const out = await ec2.send(
        new ec2Mod.DescribeVolumesCommand({
          Filters: [{ Name: 'status', Values: ['available'] }],
        }),
      );
      const detectedAt = now().toISOString();
      return (out.Volumes ?? []).map((v: any) => ({
        id: `ebs-${v.VolumeId}`,
        category: 'unattached-ebs' as const,
        resourceId: String(v.VolumeId),
        region,
        estimatedMonthlyUsd: round2(Number(v.Size ?? 0) * EBS_GB_MONTH_USD),
        recommendation: `Snapshot and delete unattached ${v.Size ?? 0} GiB volume`,
        detectedAt,
      }));
    },

    async describeIdleInstances(region: string): Promise<FinOpsFinding[]> {
      const out = await ec2.send(
        new ec2Mod.DescribeInstancesCommand({
          Filters: [{ Name: 'instance-state-name', Values: ['running'] }],
        }),
      );
      const detectedAt = now().toISOString();
      const findings: FinOpsFinding[] = [];
      for (const reservation of out.Reservations ?? []) {
        for (const inst of reservation.Instances ?? []) {
          const tags: Record<string, string> = {};
          for (const t of inst.Tags ?? []) tags[String(t.Key)] = String(t.Value);
          // Never recommend touching protected workloads.
          if (String(tags.env ?? '').toLowerCase() === 'prod-locked') continue;
          const cpu = Number(inst.CpuUtilizationPercent ?? NaN);
          const idle = Number.isFinite(cpu) ? cpu < IDLE_CPU_PERCENT : false;
          if (!idle) continue;
          findings.push({
            id: `ec2-${inst.InstanceId}`,
            category: 'idle-instance',
            resourceId: String(inst.InstanceId),
            region,
            estimatedMonthlyUsd: IDLE_INSTANCE_MONTH_USD,
            recommendation: `Instance ${inst.InstanceType ?? ''} averaged ${cpu}% CPU — stop or rightsize`,
            detectedAt,
          });
        }
      }
      return findings;
    },

    async describeOrphanedAddresses(region: string): Promise<FinOpsFinding[]> {
      const out = await ec2.send(new ec2Mod.DescribeAddressesCommand({}));
      const detectedAt = now().toISOString();
      return (out.Addresses ?? [])
        .filter((a: any) => !a.AssociationId && !a.InstanceId && !a.NetworkInterfaceId)
        .map((a: any) => ({
          id: `eip-${a.AllocationId}`,
          category: 'orphaned-eip' as const,
          resourceId: String(a.AllocationId ?? a.PublicIp),
          region,
          estimatedMonthlyUsd: ORPHANED_EIP_MONTH_USD,
          recommendation: `Release unassociated Elastic IP ${a.PublicIp ?? ''}`,
          detectedAt,
        }));
    },
  };
}
