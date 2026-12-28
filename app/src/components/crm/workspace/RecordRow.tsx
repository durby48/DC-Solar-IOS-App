import { StyleSheet, Text, View } from 'react-native';

import { CustomerAvatar } from '@/components/CustomerAvatar';
import { TagPills } from '@/components/crm/workspace/TagPills';
import { colors, crmBrand, radii, spacing } from '@/constants/theme';
import { tagsOf } from '@/lib/crmTags';
import { LEAD_STATUS_LABEL, type WorkspaceRecord } from '@/lib/crmWorkspace';
import { type LeadStatus } from '@/lib/sales';

/**
 * Where they stand, on the row's second line (2026-12-28): a lead's status, a
 * customer's job stage. A dot and plain words, so it never reads as a third tag.
 */
const LEAD_DOT: Record<LeadStatus, string> = {
  new: colors.sun,
  contacted: colors.gold,
  interested: colors.sage,
  scheduled: colors.olive,
  visit_done: colors.olive,
  estimating: colors.oliveMid,
  won: colors.oliveDeep,
  lost: colors.danger,
};
function statusOf(r: WorkspaceRecord, salesView: boolean): { label: string; dot: string } {
  if (r.kind === 'lead') {
    const status = r.lead?.status ?? 'new';
    // Reps call an untouched lead a Prospect, as the right column does.
    const label = status === 'new' ? (salesView ? 'Prospect' : 'New') : (LEAD_STATUS_LABEL[status] ?? status);
    return { label, dot: LEAD_DOT[status] ?? colors.sage };
  }
  if (r.currentJob) {
    const unpaid = r.serviceStatus === 'unpaid' ? ' · Not paid' : '';
    return {
      label: `${r.currentJob.stage ?? 'No stage'}${unpaid}`,
      dot: r.currentJob.stage === 'Complete' ? colors.oliveDeep : colors.sage,
    };
  }
  if (r.referral) return { label: r.customer?.business_name ?? 'Referral partner', dot: colors.sage };
  return { label: 'No jobs yet', dot: colors.borderStrong };
}

function relativeTime(iso: string | null): string {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (seconds < 90) return 'now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(then).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/**
 * What a person looks like in a list: initials, name, who they are assigned
 * to, status and the two tags. ONE component for the CRM's left column and the
 * Phone list (2026-12-28, Devon: "identical to the main crm workspace
 * column"). The caller draws the pressable around it.
 */
export function RecordRow({
  record,
  owner,
  salesView = false,
  preview,
}: {
  record: WorkspaceRecord;
  owner: { label: string; assigned: boolean } | null;
  salesView?: boolean;
  /** The Phone list: the last text or call, on a line of its own. */
  preview?: string;
}) {
  const unread = record.unread > 0;
  const status = statusOf(record, salesView);
  return (
    <>
      <CustomerAvatar customer={{ id: record.id, name: record.name }} size={36} url={null} brand />
      <View style={styles.rowBody}>
        <View style={styles.rowTop}>
          <Text style={[styles.name, unread && styles.nameUnread]} numberOfLines={1}>
            {record.name}
          </Text>
          {record.optedOut ? (
            <View style={styles.stopPill}>
              <Text style={styles.stopPillText}>STOP</Text>
            </View>
          ) : null}
          {unread ? (
            <View style={styles.unreadPill}>
              <Text style={styles.unreadPillText}>{record.unread}</Text>
            </View>
          ) : null}
          <Text style={styles.time}>{relativeTime(record.lastActivityAt)}</Text>
        </View>
        <View style={styles.rowMiddle}>
          {owner ? (
            <Text style={[styles.owner, !owner.assigned && styles.ownerNobody]} numberOfLines={1}>
              {owner.label}
            </Text>
          ) : null}
          <View style={[styles.statusDot, { backgroundColor: status.dot }]} />
          <Text style={styles.status} numberOfLines={1}>
            {status.label}
          </Text>
        </View>
        <TagPills {...tagsOf(record)} />
        {preview ? (
          <Text style={[styles.preview, unread && styles.previewUnread]} numberOfLines={2}>
            {preview}
          </Text>
        ) : null}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  rowBody: { flex: 1, minWidth: 0, gap: 3 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  name: { flex: 1, color: colors.ink, fontSize: 14, fontWeight: '600' },
  nameUnread: { fontWeight: '800' },
  rowMiddle: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  owner: { flexShrink: 1, color: crmBrand.fg, fontSize: 12, fontWeight: '800' },
  ownerNobody: { color: colors.accentBrass, fontWeight: '700' },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  status: { flexShrink: 1, color: colors.inkSoft, fontSize: 12, fontWeight: '600' },
  time: { color: colors.inkSoft, fontSize: 11, fontWeight: '600' },
  stopPill: { backgroundColor: colors.dangerSoft, borderRadius: radii.pill, paddingHorizontal: 6, paddingVertical: 1 },
  stopPillText: { color: colors.danger, fontSize: 9, fontWeight: '800' },
  unreadPill: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    backgroundColor: crmBrand.fg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unreadPillText: { color: colors.textInverse, fontSize: 10, fontWeight: '800' },
  preview: { color: colors.inkSoft, fontSize: 13, fontWeight: '500' },
  previewUnread: { color: colors.ink, fontWeight: '700' },
});
