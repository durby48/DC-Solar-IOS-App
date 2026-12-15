import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';

import { Btn, Field, formStyles, NumInput, Panel, Row, Seg, Stat, TextField, Toggle, Warn } from '@/components/solar/Form';
import { HtmlPreview } from '@/components/solar/HtmlPreview';
import { MonthlyBars } from '@/components/solar/MonthlyBars';
import { StatusTag } from '@/components/solar/RecordSolarProposals';
import { CAN_DRAW_ROOFS, SolarDesignMap } from '@/components/solar/SolarDesignMap';
import { colors, hubColors, radii, spacing } from '@/constants/theme';
import { useRoleGate } from '@/lib/role';
import { deriveProposal, moduleDims, pickEquipment, rackingRowGap, storedTotals, suggestedKw } from '@/lib/solar/compute';
import { DEFAULT_RATE_PER_KWH, formatKwh, formatMoney, ITC_DISCLAIMER } from '@/lib/solar/finance';
import { M2_TO_FT2, polygonAreaM2 } from '@/lib/solar/geo';
import { areaModuleCount, fillArea } from '@/lib/solar/layout';
import { arraysFromAreas, estimateProduction, geocodeAddress } from '@/lib/solar/production';
import { buildProposalHtml } from '@/lib/solar/proposalHtml';
import { createProposalPdf } from '@/lib/solar/proposalPdf';
import { deleteProposal, fetchEquipment, fetchProposal, newRoofArea, saveProposal, STATUS_LABEL } from '@/lib/solar/proposals';
import { roofLoadPsf, specNumber } from '@/lib/solar/sizing';
import { MONTHS, PROPOSAL_STATUSES, type Equipment, type LatLng, type RoofArea, type SolarProposal } from '@/lib/solar/types';

/**
 * `/solar/[id]` — the solar proposal editor (2026-12-14).
 *
 * Seven steps on one screen: Site · Usage · Design · Equipment · Production ·
 * Pricing · Proposal. Every edit autosaves (1 s after the last change) to
 * `solar_proposals`; the derived numbers (lib/solar/compute.ts) are written
 * back as design.totals / pricing.totals so lists and SQL can read them.
 *
 * Roofs are DRAWN on the web (Leaflet satellite, click the corners); the
 * phone shows the saved design read-only and can still add a roof by module
 * count, change settings, price and send. Production calls PVWatts only when
 * the button is pressed (NREL's free key allows ~10 calls an hour) and keeps
 * the answer on the row.
 */
type Tab = 'site' | 'usage' | 'design' | 'equipment' | 'production' | 'pricing' | 'proposal';
const TABS: { key: Tab; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: 'site', label: 'Site', icon: 'location-outline' },
  { key: 'usage', label: 'Usage', icon: 'flash-outline' },
  { key: 'design', label: 'Design', icon: 'grid-outline' },
  { key: 'equipment', label: 'Equipment', icon: 'construct-outline' },
  { key: 'production', label: 'Production', icon: 'sunny-outline' },
  { key: 'pricing', label: 'Pricing', icon: 'cash-outline' },
  { key: 'proposal', label: 'Proposal', icon: 'document-text-outline' },
];
const FT = 3.28084;

export default function SolarProposalEditor() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { phase, role } = useRoleGate();
  const allowed = role?.isAdmin === true || role?.isSales === true;
  const { width } = useWindowDimensions();
  const wide = width >= 1000;

  const [p, setP] = useState<SolarProposal | null>(null);
  const [missing, setMissing] = useState(false);
  const [catalogue, setCatalogue] = useState<Equipment[]>([]);
  const [tab, setTab] = useState<Tab>('site');
  const [saveState, setSaveState] = useState<'saved' | 'dirty' | 'saving' | 'error'>('saved');
  const [saveError, setSaveError] = useState<string | null>(null);

  // ---------------------------------------------------------------- load
  useEffect(() => {
    if (phase !== 'ready' || !allowed || !id) return;
    let alive = true;
    void Promise.all([fetchProposal(String(id)), fetchEquipment()]).then(([row, eq]) => {
      if (!alive) return;
      setCatalogue(eq);
      if (!row) setMissing(true);
      else {
        setP(row);
        if (row.design.roof_areas.length) setTab('design');
      }
    });
    return () => {
      alive = false;
    };
  }, [phase, allowed, id]);

  const derived = useMemo(() => (p ? deriveProposal(p, catalogue) : null), [p, catalogue]);

  // ---------------------------------------------------------------- autosave
  const latest = useRef<SolarProposal | null>(null);
  latest.current = p;
  const catalogueRef = useRef(catalogue);
  catalogueRef.current = catalogue;
  const dirty = useRef(false);
  const inflight = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(async () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const cur = latest.current;
    if (!cur || !dirty.current) return;
    if (inflight.current) {
      timer.current = setTimeout(() => void flush(), 500);
      return;
    }
    inflight.current = true;
    dirty.current = false;
    setSaveState('saving');
    const totals = storedTotals(deriveProposal(cur, catalogueRef.current));
    const res = await saveProposal(cur.id, {
      title: cur.title,
      status: cur.status,
      sent_at: cur.sent_at,
      site: cur.site,
      usage: cur.usage,
      design: { ...cur.design, totals: totals.design },
      production: cur.production,
      pricing: { ...cur.pricing, totals: totals.pricing },
      notes: cur.notes,
    });
    inflight.current = false;
    if (res.ok) {
      setSaveState(dirty.current ? 'dirty' : 'saved');
      setSaveError(null);
    } else {
      dirty.current = true;
      setSaveState('error');
      setSaveError(res.message);
    }
  }, []);

  const update = useCallback(
    (fn: (prev: SolarProposal) => SolarProposal) => {
      setP((prev) => (prev ? fn(prev) : prev));
      dirty.current = true;
      setSaveState('dirty');
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 1000);
    },
    [flush],
  );

  // Save what is pending when leaving the screen / closing the tab.
  useEffect(() => {
    const onUnload = () => void flush();
    if (Platform.OS === 'web' && typeof window !== 'undefined') window.addEventListener('beforeunload', onUnload);
    return () => {
      if (Platform.OS === 'web' && typeof window !== 'undefined') window.removeEventListener('beforeunload', onUnload);
      void flush();
    };
  }, [flush]);

  // ---------------------------------------------------------------- gates
  if (phase === 'loading' || (allowed && !p && !missing)) {
    return (
      <View style={styles.center}>
        <Stack.Screen options={{ title: 'Solar proposal' }} />
        <ActivityIndicator color={hubColors.crm.fg} />
      </View>
    );
  }
  if (!allowed || missing || !p || !derived) {
    return (
      <View style={styles.center}>
        <Stack.Screen options={{ title: 'Solar proposal' }} />
        <Text style={formStyles.body}>{!allowed ? 'Solar proposals are for administrators and sales.' : 'This proposal was not found, or it is not yours to open.'}</Text>
      </View>
    );
  }

  const saveLabel =
    saveState === 'saving' ? 'Saving…' : saveState === 'dirty' ? 'Unsaved changes' : saveState === 'error' ? `Not saved: ${saveError ?? 'error'}` : 'All changes saved';

  const body = (() => {
    const props = { p, derived, update, catalogue, wide };
    switch (tab) {
      case 'site':
        return <SiteTab {...props} />;
      case 'usage':
        return <UsageTab {...props} />;
      case 'design':
        return <DesignTab {...props} />;
      case 'equipment':
        return <EquipmentTab {...props} />;
      case 'production':
        return <ProductionTab {...props} />;
      case 'pricing':
        return <PricingTab {...props} />;
      case 'proposal':
        return (
          <ProposalTab
            {...props}
            preparedBy={role?.displayName ?? null}
            canDelete={role?.isAdmin === true || (!!role?.email && p.created_by?.toLowerCase() === role.email.toLowerCase())}
            onDeleted={() => router.replace('/solar' as never)}
            flush={flush}
          />
        );
    }
  })();

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: p.proposal_number || 'Solar proposal' }} />
      <View style={styles.header}>
        <View style={styles.headerMain}>
          <TextInput
            value={p.title}
            onChangeText={(t) => update((x) => ({ ...x, title: t }))}
            placeholder="Proposal title"
            placeholderTextColor={colors.textMuted}
            style={styles.titleInput}
          />
          <Text style={[styles.saveText, saveState === 'error' && styles.saveError]} numberOfLines={1}>
            {p.proposal_number} · {saveLabel}
          </Text>
        </View>
        <StatusTag status={p.status} />
      </View>
      <View style={styles.summary}>
        <Text style={styles.summaryText} numberOfLines={1}>
          {derived.size.modules} modules · {derived.size.kw_dc.toFixed(2)} kW DC · {formatKwh(derived.financials.annual_production_kwh)}/yr ·{' '}
          {formatMoney(derived.financials.price)}
        </Text>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabs} contentContainerStyle={styles.tabsContent}>
        {TABS.map((t) => (
          <Pressable
            key={t.key}
            onPress={() => {
              void flush();
              setTab(t.key);
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === t.key }}
            style={[styles.tab, tab === t.key && styles.tabOn]}>
            <Ionicons name={t.icon} size={15} color={tab === t.key ? colors.textInverse : colors.olive} />
            <Text style={[styles.tabText, tab === t.key && styles.tabTextOn]}>{t.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <ScrollView style={styles.flex} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        {body}
      </ScrollView>
    </View>
  );
}

interface TabProps {
  p: SolarProposal;
  derived: ReturnType<typeof deriveProposal>;
  update: (fn: (prev: SolarProposal) => SolarProposal) => void;
  catalogue: Equipment[];
  wide: boolean;
}

// ==================================================================== Site
function SiteTab({ p, update }: TabProps) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const site = p.site;
  const setSite = (patch: Partial<SolarProposal['site']>) => update((x) => ({ ...x, site: { ...x.site, ...patch } }));
  const locate = async () => {
    setBusy(true);
    setMsg(null);
    const res = await geocodeAddress(site.address);
    setBusy(false);
    if (res.ok) {
      setSite({ lat: res.lat, lng: res.lng, geocode_approx: res.approx });
      setMsg(`Found: ${res.matched}${res.approx ? ' (approximate, check the pin)' : ''}`);
    } else setMsg(res.message);
  };
  const center: LatLng | null = site.lat != null && site.lng != null ? [site.lat, site.lng] : null;
  return (
    <>
      <Panel title="Customer and site">
        <Row>
          <Field label="Customer or business name" width="full">
            <TextField value={site.customer_name} onChange={(v) => setSite({ customer_name: v })} />
          </Field>
          <Field label="Site address" width="full">
            <TextField value={site.address} onChange={(v) => setSite({ address: v })} placeholder="Street, city, state ZIP" />
          </Field>
        </Row>
        <Row>
          <Btn label="Locate address" onPress={() => void locate()} busy={busy} disabled={site.address.trim().length < 6} kind="secondary" />
          <Field label="Latitude">
            <NumInput value={site.lat} onChange={(v) => setSite({ lat: v })} digits={6} min={-90} max={90} />
          </Field>
          <Field label="Longitude">
            <NumInput value={site.lng} onChange={(v) => setSite({ lng: v })} digits={6} min={-180} max={180} />
          </Field>
        </Row>
        {msg ? <Text style={formStyles.muted}>{msg}</Text> : null}
        <Row>
          <Field label="Type">
            <Seg
              options={[
                { value: 'commercial', label: 'Commercial' },
                { value: 'residential', label: 'Residential' },
              ]}
              value={site.segment}
              onChange={(v) => setSite({ segment: v })}
            />
          </Field>
          <Field label="Service voltage" hint="Sets microinverters per 20 A branch">
            <Seg
              options={[
                { value: 240, label: '240 V' },
                { value: 208, label: '208 V' },
              ]}
              value={site.service_voltage}
              onChange={(v) => setSite({ service_voltage: v })}
            />
          </Field>
        </Row>
        <Field label="Building notes (roof type, age, parapet, obstructions)" width="full">
          <TextField value={site.building_notes} onChange={(v) => setSite({ building_notes: v })} multiline />
        </Field>
      </Panel>
      <Panel title="Satellite">
        <SolarDesignMap center={center} areas={p.design.roof_areas} selectedId={null} editable={false} height={300} fitKey={center ? 1 : 0} />
        {!center ? <Text style={formStyles.muted}>Locate the address to put the site on the map.</Text> : null}
      </Panel>
    </>
  );
}

// ==================================================================== Usage
function UsageTab({ p, derived, update }: TabProps) {
  const u = p.usage;
  const setUsage = (patch: Partial<SolarProposal['usage']>) => update((x) => ({ ...x, usage: { ...x.usage, ...patch } }));
  const setSite = (patch: Partial<SolarProposal['site']>) => update((x) => ({ ...x, site: { ...x.site, ...patch } }));
  const annual = derived.usageMonthly ? derived.usageMonthly.reduce((a, b) => a + b, 0) : 0;
  const kw = suggestedKw(annual);
  const watts = specNumber(derived.equipment.module, 'watts', 440);
  const monthly = u.input === 'bill' ? u.monthly_bill : u.monthly_kwh;
  return (
    <>
      <Panel title="Utility">
        <Row>
          <Field label="Utility">
            <TextField value={p.site.utility} onChange={(v) => setSite({ utility: v })} />
          </Field>
          <Field label="Rate $/kWh" hint={`Use the customer's bills (default ${DEFAULT_RATE_PER_KWH}: EIA Missouri commercial average)`}>
            <NumInput value={p.site.rate_per_kwh} onChange={(v) => setSite({ rate_per_kwh: v ?? 0 })} digits={4} min={0} />
          </Field>
        </Row>
      </Panel>
      <Panel title="Usage">
        <Seg
          options={[
            { value: 'bill', label: 'Monthly bills $' },
            { value: 'kwh', label: 'Monthly kWh' },
            { value: 'average', label: 'Average' },
          ]}
          value={u.input}
          onChange={(v) => setUsage({ input: v })}
        />
        {u.input === 'average' ? (
          <Row>
            <Field label="Average monthly bill $">
              <NumInput value={u.avg_bill} onChange={(v) => setUsage({ avg_bill: v })} digits={2} min={0} />
            </Field>
            <Field label="or annual kWh">
              <NumInput value={u.annual_kwh} onChange={(v) => setUsage({ annual_kwh: v })} digits={0} min={0} />
            </Field>
          </Row>
        ) : (
          <View style={styles.months}>
            {MONTHS.map((m, i) => (
              <View key={m} style={styles.month}>
                <Text style={formStyles.muted}>{m}</Text>
                <NumInput
                  value={monthly[i] ?? null}
                  onChange={(v) => {
                    const next = monthly.slice();
                    next[i] = v;
                    setUsage(u.input === 'bill' ? { monthly_bill: next } : { monthly_kwh: next });
                  }}
                  digits={u.input === 'bill' ? 2 : 0}
                  min={0}
                />
              </View>
            ))}
          </View>
        )}
        <Text style={formStyles.muted}>Blank months use the average of the months entered.</Text>
      </Panel>
      <Panel title="What that means">
        <Row>
          <Stat label="Annual usage" value={annual ? formatKwh(annual) : '—'} />
          <Stat label="Avg per month" value={annual ? formatKwh(annual / 12) : '—'} />
          <Stat label="Size for 100%" value={kw ? `${kw.toFixed(1)} kW` : '—'} tone="green" />
          <Stat label={`Modules at ${watts} W`} value={kw ? String(Math.ceil((kw * 1000) / watts)) : '—'} />
        </Row>
        {derived.usageMonthly ? <MonthlyBars production={derived.productionMonthly} usage={derived.usageMonthly} /> : null}
        <Text style={formStyles.muted}>Sized at the Kansas City yield for south rows at 10° (about 1,365 kWh per kW a year).</Text>
      </Panel>
    </>
  );
}

// ==================================================================== Design
function DesignTab({ p, derived, update, wide }: TabProps) {
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState<LatLng[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(p.design.roof_areas[0]?.id ?? null);
  const [fitKey, setFitKey] = useState(1);
  const dims = moduleDims(derived.equipment.module);
  const center: LatLng | null = p.site.lat != null && p.site.lng != null ? [p.site.lat, p.site.lng] : null;

  // One racking per proposal for now (RoofArea.racking is kept for later).
  const refill = (a: RoofArea): RoofArea =>
    a.polygon.length >= 3 ? fillArea(a, dims, { row_gap_m: rackingRowGap(derived.equipment.racking, a.orientation) }).area : a;
  const setAreas = (fn: (areas: RoofArea[]) => RoofArea[]) => update((x) => ({ ...x, design: { ...x.design, roof_areas: fn(x.design.roof_areas) } }));
  const patchArea = (id: string, patch: Partial<RoofArea>, refit = true) =>
    setAreas((areas) => areas.map((a) => (a.id === id ? (refit ? refill({ ...a, ...patch }) : { ...a, ...patch }) : a)));

  const defaultsFromRacking = (): Partial<RoofArea> => {
    const r = derived.equipment.racking;
    return {
      tilt: specNumber(r, 'tilt', 10),
      orientation: r?.specs?.orientation === 'east_west' ? 'east_west' : 'south',
      azimuth: r?.specs?.orientation === 'east_west' ? 90 : 180,
      portrait: r?.specs?.module_orientation === 'portrait',
    };
  };

  const finishDraft = () => {
    if (draft.length < 3) return;
    const area = refill(newRoofArea({ ...defaultsFromRacking(), polygon: draft }, p.design.roof_areas.length));
    setAreas((areas) => [...areas, area]);
    setSelectedId(area.id);
    setDraft([]);
    setDrawing(false);
  };

  const addByCount = () => {
    const area = newRoofArea({ ...defaultsFromRacking(), count_override: 0, name: `Roof ${p.design.roof_areas.length + 1}` }, p.design.roof_areas.length);
    setAreas((areas) => [...areas, area]);
    setSelectedId(area.id);
  };

  const map = (
    <SolarDesignMap
      center={center}
      areas={p.design.roof_areas}
      selectedId={selectedId}
      draft={draft}
      drawing={drawing}
      editable
      height={wide ? 620 : 420}
      fitKey={fitKey}
      onMapClick={(pt) => setDraft((d) => [...d, pt])}
      onSelect={setSelectedId}
      onMoveVertex={(areaId, i, pt) => {
        const a = p.design.roof_areas.find((x) => x.id === areaId);
        if (a) patchArea(areaId, { polygon: a.polygon.map((q, k) => (k === i ? pt : q)) });
      }}
      onDeleteVertex={(areaId, i) => {
        const a = p.design.roof_areas.find((x) => x.id === areaId);
        if (a && a.polygon.length > 3) patchArea(areaId, { polygon: a.polygon.filter((_, k) => k !== i) });
      }}
      onInsertVertex={(areaId, i, pt) => {
        const a = p.design.roof_areas.find((x) => x.id === areaId);
        if (a) patchArea(areaId, { polygon: [...a.polygon.slice(0, i), pt, ...a.polygon.slice(i)] });
      }}
    />
  );

  const toolbar = CAN_DRAW_ROOFS ? (
    drawing ? (
      <Row>
        <Text style={[formStyles.strong, styles.flex]}>Click each roof corner. {draft.length} point{draft.length === 1 ? '' : 's'}.</Text>
        <Btn label="Undo point" kind="secondary" onPress={() => setDraft((d) => d.slice(0, -1))} disabled={!draft.length} />
        <Btn label="Cancel" kind="secondary" onPress={() => { setDraft([]); setDrawing(false); }} />
        <Btn label="Finish roof" onPress={finishDraft} disabled={draft.length < 3} />
      </Row>
    ) : (
      <Row>
        <Btn label="Draw a roof" onPress={() => { setSelectedId(null); setDraft([]); setDrawing(true); }} disabled={!center && !p.design.roof_areas.length} />
        <Btn label="Add by module count" kind="secondary" onPress={addByCount} />
        <Btn label="Fit map" kind="secondary" onPress={() => setFitKey((k) => k + 1)} />
        {!center ? <Text style={formStyles.muted}>Locate the site first (Site tab).</Text> : null}
      </Row>
    )
  ) : (
    <Row>
      <Text style={[formStyles.muted, styles.flex]}>Draw roofs on app.dcsolarkc.com. Here you can change settings, or add a roof by module count.</Text>
      <Btn label="Add by module count" kind="secondary" onPress={addByCount} />
    </Row>
  );

  const list = (
    <View style={styles.gap}>
      <Panel title="System">
        <Row>
          <Stat label="Modules" value={String(derived.size.modules)} tone="green" />
          <Stat label="kW DC" value={derived.size.kw_dc.toFixed(2)} />
          <Stat label="kW AC" value={derived.size.kw_ac.toFixed(2)} />
          <Stat label="Roof area" value={`${Math.round(derived.totals.roof_area_m2 * M2_TO_FT2).toLocaleString('en-US')} ft²`} />
        </Row>
      </Panel>
      {p.design.roof_areas.length === 0 ? <Text style={formStyles.body}>No roofs yet.</Text> : null}
      {p.design.roof_areas.map((a) => (
        <AreaCard
          key={a.id}
          area={a}
          selected={a.id === selectedId}
          onSelect={() => setSelectedId(a.id)}
          onPatch={(patch, refit) => patchArea(a.id, patch, refit)}
          onRefill={() => patchArea(a.id, {}, true)}
          onDelete={() => {
            setAreas((areas) => areas.filter((x) => x.id !== a.id));
            if (selectedId === a.id) setSelectedId(null);
          }}
        />
      ))}
    </View>
  );

  if (wide) {
    return (
      <View style={styles.split}>
        <View style={styles.splitMain}>
          {toolbar}
          {map}
          <Text style={formStyles.muted}>Drag a corner to move it, right-click a corner to delete it, click an edge label to add a corner. Modules refill on every change.</Text>
        </View>
        <View style={styles.splitSide}>{list}</View>
      </View>
    );
  }
  return (
    <>
      {toolbar}
      {map}
      {list}
    </>
  );
}

function AreaCard({
  area,
  selected,
  onSelect,
  onPatch,
  onRefill,
  onDelete,
}: {
  area: RoofArea;
  selected: boolean;
  onSelect: () => void;
  onPatch: (patch: Partial<RoofArea>, refit?: boolean) => void;
  onRefill: () => void;
  onDelete: () => void;
}) {
  const areaFt2 = polygonAreaM2(area.polygon) * M2_TO_FT2;
  const drawn = area.polygon.length >= 3;
  return (
    <Panel
      style={selected ? styles.areaSelected : undefined}
      title={`${area.name} · ${areaModuleCount(area)} modules`}
      right={
        <Pressable onPress={onSelect} hitSlop={6}>
          <Text style={styles.link}>{selected ? 'Selected' : 'Select'}</Text>
        </Pressable>
      }>
      <Row>
        <Field label="Name">
          <TextField value={area.name} onChange={(v) => onPatch({ name: v }, false)} />
        </Field>
        <Field label="Layout">
          <Seg
            options={[
              { value: 'south', label: 'South rows' },
              { value: 'east_west', label: 'East-west' },
            ]}
            value={area.orientation}
            onChange={(v) => onPatch({ orientation: v, azimuth: v === 'east_west' ? 90 : 180 })}
          />
        </Field>
        <Field label="Modules">
          <Seg
            options={[
              { value: 'landscape', label: 'Landscape' },
              { value: 'portrait', label: 'Portrait' },
            ]}
            value={area.portrait ? 'portrait' : 'landscape'}
            onChange={(v) => onPatch({ portrait: v === 'portrait' })}
          />
        </Field>
      </Row>
      <Row>
        <Field label="Tilt °">
          <NumInput value={area.tilt} onChange={(v) => onPatch({ tilt: v ?? 0 })} digits={1} min={0} max={60} allowEmpty={false} />
        </Field>
        <Field label={area.orientation === 'east_west' ? 'East face azimuth °' : 'Azimuth °'} hint={area.effective_azimuth != null ? `Rows follow the roof: ${Math.round(area.effective_azimuth)}°` : null}>
          <NumInput value={area.azimuth} onChange={(v) => onPatch({ azimuth: v ?? 180 })} digits={0} min={0} max={360} allowEmpty={false} />
        </Field>
        <Field label="Setback ft">
          <NumInput value={area.setback_m * FT} onChange={(v) => onPatch({ setback_m: (v ?? 0) / FT })} digits={1} min={0} />
        </Field>
        <Field label="Row pitch ft" hint={area.used_row_pitch_m ? `Using ${(area.used_row_pitch_m * FT).toFixed(2)} ft` : 'Blank = automatic'}>
          <NumInput value={area.row_pitch_m != null ? area.row_pitch_m * FT : null} onChange={(v) => onPatch({ row_pitch_m: v ? v / FT : null })} digits={2} min={0} />
        </Field>
        <Field label="Module gap in">
          <NumInput value={area.module_gap_m * 39.3701} onChange={(v) => onPatch({ module_gap_m: (v ?? 0) / 39.3701 })} digits={1} min={0} />
        </Field>
      </Row>
      <Row>
        <Field label="Module count override" hint={drawn ? `Auto-fill: ${area.module_count}` : 'No outline drawn: this is the count'}>
          <NumInput value={area.count_override} onChange={(v) => onPatch({ count_override: v != null ? Math.round(v) : null }, false)} digits={0} min={0} />
        </Field>
        <Text style={[formStyles.muted, styles.flex]}>{drawn ? `${Math.round(areaFt2).toLocaleString('en-US')} ft² outline` : ''}</Text>
      </Row>
      <Row>
        {drawn ? <Btn label="Auto-fill modules" onPress={onRefill} /> : null}
        {drawn && area.modules.length ? (
          <Btn label="Clear modules" kind="secondary" onPress={() => onPatch({ modules: [], module_count: 0 }, false)} />
        ) : null}
        <Btn label="Delete roof" kind="danger" onPress={onDelete} />
      </Row>
    </Panel>
  );
}

// ==================================================================== Equipment
function EquipmentTab({ p, derived, update, catalogue }: TabProps) {
  const picked = pickEquipment(p.design, catalogue);
  const choose = (key: 'module_id' | 'inverter_id' | 'racking_id' | 'monitoring_id', idValue: string) =>
    update((x) => ({ ...x, design: { ...x.design, [key]: idValue } }));
  const group = (kind: Equipment['kind'], key: 'module_id' | 'inverter_id' | 'racking_id' | 'monitoring_id', current: Equipment | null, title: string) => {
    const items = catalogue.filter((e) => e.kind === kind && e.active);
    return (
      <Panel title={title}>
        {items.length === 0 ? <Text style={formStyles.muted}>Nothing in the catalogue yet.</Text> : null}
        <View style={styles.chips}>
          {items.map((e) => (
            <Pressable key={e.id} onPress={() => choose(key, e.id)} style={[styles.chip, current?.id === e.id && styles.chipOn]}>
              <Text style={[styles.chipText, current?.id === e.id && styles.chipTextOn]}>
                {e.brand} {e.model}
              </Text>
            </Pressable>
          ))}
        </View>
        {current ? (
          <Text style={formStyles.muted}>
            {Object.entries(current.specs)
              .filter(([k, v]) => k !== 'verify' && (typeof v === 'number' || typeof v === 'string'))
              .slice(0, 10)
              .map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`)
              .join(' · ')}
            {current.specs.verify === true ? '  ·  NOT YET CHECKED AGAINST THE DATASHEET' : ''}
          </Text>
        ) : null}
      </Panel>
    );
  };
  const load = roofLoadPsf(picked.module, picked.racking);
  return (
    <>
      {group('module', 'module_id', picked.module, 'Module')}
      {group('inverter', 'inverter_id', picked.inverter, 'Microinverter')}
      {group('racking', 'racking_id', picked.racking, 'Racking')}
      {group('monitoring', 'monitoring_id', picked.monitoring, 'Monitoring')}
      <Panel title={`Electrical at ${p.site.service_voltage} V`}>
        <Row>
          <Stat label="Microinverters" value={String(derived.size.micros)} />
          <Stat label="20 A branches" value={String(derived.size.branches)} />
          <Stat label="Gateways" value={String(Math.max(derived.size.modules ? 1 : 0, derived.size.ecus))} />
          <Stat label="DC / AC" value={derived.size.dc_ac_ratio ? derived.size.dc_ac_ratio.toFixed(2) : '—'} />
          {load ? <Stat label="Added load (typ.)" value={`${load} psf`} /> : null}
        </Row>
      </Panel>
      <Panel title="Bill of materials">
        {derived.bom.length === 0 ? <Text style={formStyles.muted}>Add modules on the Design tab.</Text> : null}
        {derived.bom.map((l) => (
          <View key={l.key} style={styles.bom}>
            <View style={styles.flex}>
              <Text style={formStyles.strong}>
                {l.item}
                {l.estimate ? <Text style={styles.estimate}>  estimate</Text> : null}
              </Text>
              <Text style={formStyles.muted}>{l.detail}</Text>
            </View>
            <Text style={styles.qty}>
              {l.qty.toLocaleString('en-US')} {l.unit}
            </Text>
          </View>
        ))}
      </Panel>
    </>
  );
}

// ==================================================================== Production
function ProductionTab({ p, derived, update }: TabProps) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const d = p.design;
  const setDesign = (patch: Partial<SolarProposal['design']>) => update((x) => ({ ...x, design: { ...x.design, ...patch } }));
  const canRun = p.site.lat != null && p.site.lng != null && derived.size.kw_dc > 0;
  const run = async () => {
    if (!canRun) return;
    setBusy(true);
    setMsg(null);
    const areas = d.roof_areas
      .map((a) => ({ modules: areaModuleCount(a), tilt: a.tilt, azimuth: a.effective_azimuth ?? a.azimuth, orientation: a.orientation }))
      .filter((a) => a.modules > 0);
    const arrays = arraysFromAreas(areas);
    const res = await estimateProduction({
      lat: p.site.lat!,
      lng: p.site.lng!,
      system_capacity_kw: Math.round(derived.size.kw_dc * 1000) / 1000,
      tilt: Math.round(derived.tilt * 10) / 10,
      azimuth: arrays[0]?.azimuth ?? 180,
      array_type: d.array_type,
      module_type: d.module_type,
      losses: d.losses_pct,
      arrays: arrays.length ? arrays : undefined,
    });
    setBusy(false);
    if (res.ok) {
      update((x) => ({ ...x, production: res.production }));
      setMsg('Estimate saved with the proposal.');
    } else {
      update((x) => ({ ...x, production: res.fallback }));
      setMsg(`PVWatts did not answer (${res.message}). Using the offline Kansas City table.`);
    }
  };
  const f = derived.financials;
  const prod = p.production;
  return (
    <>
      <Panel title="Assumptions">
        <Row>
          <Field label="System losses %" hint="PVWatts default 14">
            <NumInput value={d.losses_pct} onChange={(v) => setDesign({ losses_pct: v ?? 14 })} digits={1} min={-5} max={99} allowEmpty={false} />
          </Field>
          <Field label="Mounting">
            <Seg
              options={[
                { value: 1, label: 'Roof mount' },
                { value: 0, label: 'Open rack' },
              ]}
              value={d.array_type === 0 ? 0 : 1}
              onChange={(v) => setDesign({ array_type: v })}
            />
          </Field>
          <Field label="Module type">
            <Seg
              options={[
                { value: 1, label: 'Premium' },
                { value: 0, label: 'Standard' },
              ]}
              value={d.module_type === 0 ? 0 : 1}
              onChange={(v) => setDesign({ module_type: v })}
            />
          </Field>
        </Row>
        <Row>
          <Btn label="Estimate production (PVWatts)" onPress={() => void run()} busy={busy} disabled={!canRun} />
          <Text style={[formStyles.muted, styles.flex]}>
            {canRun
              ? 'NREL PVWatts for this exact spot. The free key allows about ten estimates an hour, so run it when the design is done; the result is saved.'
              : 'Needs the site location (Site tab) and modules (Design tab).'}
          </Text>
        </Row>
        {msg ? <Text style={formStyles.muted}>{msg}</Text> : null}
      </Panel>
      <Panel title="Result">
        <Row>
          <Stat label="Year-1 production" value={formatKwh(f.annual_production_kwh)} tone="green" />
          <Stat label="kWh per kW" value={derived.size.kw_dc ? Math.round(f.annual_production_kwh / derived.size.kw_dc).toLocaleString('en-US') : '—'} />
          <Stat label="Offset" value={derived.usageMonthly ? `${Math.round(f.offset_pct)}%` : '—'} />
          <Stat
            label="Source"
            value={derived.productionSource === 'pvwatts' ? 'PVWatts' : derived.productionSource === 'fallback' ? 'KC table' : '—'}
          />
        </Row>
        <MonthlyBars production={derived.productionMonthly} usage={derived.usageMonthly} />
        {prod.fetched_at ? (
          <Text style={formStyles.muted}>
            Estimated {new Date(prod.fetched_at).toLocaleString('en-US')}
            {prod.station && typeof prod.station.city === 'string' ? ` · weather station ${prod.station.city as string}` : ''}
            {derived.productionStale ? ' · scaled to the current module count' : ''}
          </Text>
        ) : null}
      </Panel>
    </>
  );
}

// ==================================================================== Pricing
function PricingTab({ p, derived, update }: TabProps) {
  const pr = p.pricing;
  const setPricing = (patch: Partial<SolarProposal['pricing']>) => update((x) => ({ ...x, pricing: { ...x.pricing, ...patch } }));
  const f = derived.financials;
  const lines = (key: 'adders' | 'discounts', title: string) => (
    <Panel
      title={title}
      right={
        <Pressable onPress={() => setPricing({ [key]: [...pr[key], { label: key === 'adders' ? 'Adder' : 'Discount', amount: 0 }] })} hitSlop={6}>
          <Ionicons name="add-circle-outline" size={20} color={colors.olive} />
        </Pressable>
      }>
      {pr[key].length === 0 ? <Text style={formStyles.muted}>None.</Text> : null}
      {pr[key].map((l, i) => (
        <Row key={i}>
          <Field label="Label">
            <TextField value={l.label} onChange={(v) => setPricing({ [key]: pr[key].map((x, k) => (k === i ? { ...x, label: v } : x)) })} />
          </Field>
          <Field label="Amount $">
            <NumInput value={l.amount} onChange={(v) => setPricing({ [key]: pr[key].map((x, k) => (k === i ? { ...x, amount: v ?? 0 } : x)) })} digits={2} />
          </Field>
          <Pressable onPress={() => setPricing({ [key]: pr[key].filter((_, k) => k !== i) })} hitSlop={6} style={styles.remove}>
            <Ionicons name="trash-outline" size={18} color={colors.danger} />
          </Pressable>
        </Row>
      ))}
    </Panel>
  );
  return (
    <>
      <Panel title="Price">
        <Row>
          <Field label="Price per watt $" hint={`${derived.size.kw_dc.toFixed(2)} kW → ${formatMoney(f.base_price)}`}>
            <NumInput value={pr.price_per_watt} onChange={(v) => setPricing({ price_per_watt: v ?? 0 })} digits={3} min={0} allowEmpty={false} />
          </Field>
          <Stat label="Total price" value={formatMoney(f.price)} tone="green" />
          <Stat label="Net $/W" value={formatMoney(f.net_price_per_watt, true)} />
        </Row>
      </Panel>
      {lines('adders', 'Adders')}
      {lines('discounts', 'Discounts')}
      <Panel title="Savings assumptions">
        <Row>
          <Field label="Retail rate $/kWh" hint="From the Usage tab">
            <NumInput value={p.site.rate_per_kwh} onChange={(v) => update((x) => ({ ...x, site: { ...x.site, rate_per_kwh: v ?? 0 } }))} digits={4} min={0} />
          </Field>
          <Field label="Credit for excess $/kWh" hint="Avoided cost; blank = retail rate">
            <NumInput value={pr.export_rate} onChange={(v) => setPricing({ export_rate: v })} digits={4} min={0} />
          </Field>
          <Field label="Rate increase %/yr">
            <NumInput value={pr.utility_escalation_pct} onChange={(v) => setPricing({ utility_escalation_pct: v ?? 0 })} digits={2} />
          </Field>
          <Field label="Degradation %/yr">
            <NumInput value={pr.degradation_pct} onChange={(v) => setPricing({ degradation_pct: v ?? 0 })} digits={2} min={0} />
          </Field>
          <Field label="Years">
            <NumInput value={pr.years} onChange={(v) => setPricing({ years: v ?? 25 })} digits={0} min={1} max={40} allowEmpty={false} />
          </Field>
        </Row>
      </Panel>
      <Panel title="Incentives (estimates)">
        <Toggle label="Federal tax credit (ITC)" value={pr.itc_enabled} onChange={(v) => setPricing({ itc_enabled: v, itc_pct: v && !pr.itc_pct ? 30 : pr.itc_pct })} hint={ITC_DISCLAIMER} />
        {pr.itc_enabled ? (
          <Field label="ITC %">
            <NumInput value={pr.itc_pct} onChange={(v) => setPricing({ itc_pct: v ?? 0 })} digits={1} min={0} max={100} />
          </Field>
        ) : null}
        <Toggle label="MACRS 5-year depreciation" value={pr.macrs_enabled} onChange={(v) => setPricing({ macrs_enabled: v, bonus_enabled: v ? false : pr.bonus_enabled })} />
        <Toggle label="Bonus depreciation (100% in year 1)" value={pr.bonus_enabled} onChange={(v) => setPricing({ bonus_enabled: v, macrs_enabled: v ? false : pr.macrs_enabled })} />
        {pr.macrs_enabled || pr.bonus_enabled ? (
          <Field label="Owner's tax rate %">
            <NumInput value={pr.tax_rate_pct} onChange={(v) => setPricing({ tax_rate_pct: v ?? 0 })} digits={1} min={0} max={60} />
          </Field>
        ) : null}
      </Panel>
      <Panel title="Results">
        {derived.warnings.filter((w) => w.includes('100 kW')).map((w) => (
          <Warn key={w}>{w}</Warn>
        ))}
        <Row>
          <Stat label="Price" value={formatMoney(f.price)} />
          <Stat label="Tax credit" value={formatMoney(f.itc_amount)} />
          <Stat label="Depreciation" value={formatMoney(f.macrs_total)} />
          <Stat label="Net after incentives" value={formatMoney(f.net_after_incentives)} tone="green" />
        </Row>
        <Row>
          <Stat label="Year-1 savings" value={formatMoney(f.year1_savings)} />
          <Stat label={`${f.years.length}-yr savings`} value={formatMoney(f.savings_total)} />
          <Stat label="Payback" value={f.payback_years != null ? `${f.payback_years} yr` : '—'} />
          <Stat label="Offset" value={derived.usageMonthly ? `${Math.round(f.offset_pct)}%` : '—'} />
        </Row>
      </Panel>
    </>
  );
}

// ==================================================================== Proposal
function ProposalTab({
  p,
  derived,
  update,
  preparedBy,
  canDelete,
  onDeleted,
  flush,
}: TabProps & { preparedBy: string | null; canDelete: boolean; onDeleted: () => void; flush: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const html = useMemo(() => buildProposalHtml(p, derived, { preparedBy }), [p, derived, preparedBy]);
  const pdf = async () => {
    setBusy(true);
    setMsg(null);
    await flush();
    const name = `${p.proposal_number}-${(p.site.customer_name || 'Solar').replace(/[^A-Za-z0-9]+/g, '-')}-Proposal.pdf`;
    const res = await createProposalPdf(html, name);
    setBusy(false);
    setMsg(res.ok ? (Platform.OS === 'web' ? 'Choose "Save as PDF" in the print window.' : null) : res.message);
  };
  return (
    <>
      <Panel title="Status">
        <Seg
          options={PROPOSAL_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
          value={p.status}
          onChange={(s) => update((x) => ({ ...x, status: s, sent_at: s === 'sent' && !x.sent_at ? new Date().toISOString() : x.sent_at }))}
        />
        {p.sent_at ? <Text style={formStyles.muted}>Marked sent {new Date(p.sent_at).toLocaleDateString('en-US')}</Text> : null}
      </Panel>
      {derived.warnings.length ? (
        <Panel title="Check before sending">
          {derived.warnings.map((w) => (
            <Warn key={w}>{w}</Warn>
          ))}
        </Panel>
      ) : null}
      <Panel title="Notes printed on the proposal">
        <TextField value={p.notes ?? ''} onChange={(v) => update((x) => ({ ...x, notes: v || null }))} multiline placeholder="Scope, exclusions, schedule…" />
      </Panel>
      <Row>
        <Btn label="Create PDF" onPress={() => void pdf()} busy={busy} disabled={derived.size.modules === 0} />
        {msg ? <Text style={[formStyles.muted, styles.flex]}>{msg}</Text> : null}
      </Row>
      <HtmlPreview html={html} height={Platform.OS === 'web' ? 1100 : 640} />
      {canDelete ? (
        <Panel title="Delete">
          {confirmDelete ? (
            <Row>
              <Text style={[formStyles.body, styles.flex]}>Delete {p.proposal_number} for good?</Text>
              <Btn label="Cancel" kind="secondary" onPress={() => setConfirmDelete(false)} />
              <Btn
                label="Delete"
                kind="danger"
                onPress={async () => {
                  const res = await deleteProposal(p.id);
                  if (res.ok) onDeleted();
                  else setMsg(res.message);
                }}
              />
            </Row>
          ) : (
            <Btn label="Delete this proposal" kind="danger" onPress={() => setConfirmDelete(true)} />
          )}
        </Panel>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.canvas },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.lg, backgroundColor: colors.canvas },
  flex: { flex: 1 },
  gap: { gap: spacing.md },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    backgroundColor: colors.surface,
  },
  headerMain: { flex: 1, gap: 2 },
  titleInput: { color: colors.ink, fontSize: 18, fontWeight: '800', paddingVertical: 4 },
  saveText: { color: colors.textMuted, fontSize: 12, fontWeight: '600' },
  saveError: { color: colors.danger },
  summary: { backgroundColor: colors.surface, paddingHorizontal: spacing.md, paddingBottom: spacing.sm },
  summaryText: { color: colors.olive, fontSize: 13, fontWeight: '800' },
  tabs: { flexGrow: 0, backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.line },
  tabsContent: { paddingHorizontal: spacing.md, paddingBottom: spacing.sm, gap: spacing.xs },
  tab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.line,
    minHeight: 38,
  },
  tabOn: { backgroundColor: colors.olive, borderColor: colors.olive },
  tabText: { color: colors.olive, fontSize: 13, fontWeight: '800' },
  tabTextOn: { color: colors.textInverse },
  body: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xxl * 2 },
  months: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  month: { width: 96, gap: 2 },
  split: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  splitMain: { flex: 2, gap: spacing.sm },
  splitSide: { flex: 1, minWidth: 340 },
  areaSelected: { borderColor: colors.gold, borderWidth: 2 },
  link: { color: colors.olive, fontSize: 12, fontWeight: '800' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.canvas },
  chipOn: { backgroundColor: colors.olive, borderColor: colors.olive },
  chipText: { color: colors.ink, fontSize: 13, fontWeight: '700' },
  chipTextOn: { color: colors.textInverse },
  bom: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  qty: { color: colors.ink, fontSize: 14, fontWeight: '800', fontVariant: ['tabular-nums'] },
  estimate: { color: colors.amber, fontSize: 11, fontWeight: '800' },
  remove: { padding: 8, alignSelf: 'center' },
});
