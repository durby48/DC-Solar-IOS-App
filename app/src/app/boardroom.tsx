import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AgentAvatar, AgentSeat, BriefingCardView } from '@/components/board/BoardParts';
import { LiveTalk, type LiveTalkTarget } from '@/components/board/LiveTalk';
import { MemorySheet } from '@/components/board/MemorySheet';
import { AppText, Button, Card, Chip, EmptyState } from '@/components/ui';
import { colors, radii, spacing } from '@/constants/theme';
import { useAdminOnlyScreen } from '@/lib/adminGate';
import {
  beginListening,
  clearAssistantError,
  finishListening,
  loadAssistantSettings,
  stopAll,
  useAssistant,
  useAssistantCallGuard,
  voiceInputAvailable,
} from '@/lib/assistantSession';
import {
  askBoard,
  fetchBoard,
  fetchBoardStatus,
  formatMeetingDate,
  HOMEWORK_TIME_LABEL,
  MEETING_TIME_LABEL,
  MEMORY_KINDS,
  replyAsMemory,
  replyAsTask,
  sentencesOf,
  setMonthlyCap,
  todayCentral,
  type BoardAgent,
  type BoardBriefing,
  type BoardLoad,
  type BoardStatus,
  type MemoryKind,
} from '@/lib/board';
import { assignVoices, speakAs, stopBoardVoice } from '@/lib/boardVoice';
import { success, tapLight, tapMedium, warn } from '@/lib/haptics';
import { CHIEF_OF_STAFF } from '@/lib/liveVoice';
import { speechOutputSupported } from '@/lib/speech';

/**
 * THE BOARDROOM (2026-12-13) — admins only. Replaces Jarvis in the menus.
 *
 * Six report-only AI agents (board_agents) brief Devon by voice every weekday
 * at 6:45 AM Central. Their briefings (board_briefings) are written ~5:45 AM
 * by a scheduled Claude session through the DC Solar MCP connector — this
 * screen only reads and speaks them (docs/BOARDROOM.md).
 *
 *   Start meeting → each agent with a briefing speaks its script in its own
 *   free built-in voice (lib/boardVoice), cards on screen (tap → job /
 *   customer / lead / route). Pause / resume (by sentence), skip, stop.
 *   After each agent: hold-to-talk (or type) a reply, then confirm it as
 *   • a MEMORY (board_memory — this agent or the whole board),
 *   • a TASK (lib/tasks), or
 *   • a FOLLOW-UP QUESTION → `assistant` edge function (Claude API, read-only
 *     tools, monthly cap) → the answer is spoken in the agent's voice.
 *
 * No briefing today → the latest earlier one is shown, with when the
 * homework runs. Nothing is sent or changed without a tap.
 */

type Seat = { agent: BoardAgent; briefing: BoardBriefing };
type Phase = 'idle' | 'speaking' | 'paused' | 'reply' | 'answering' | 'done';

/** The meeting player: chunks = the agent's name, then each sentence. */
function useMeeting(order: Seat[], voices: Record<string, string | null>) {
  // Refs carry the live position into speech callbacks; opt out of the compiler.
  'use no memo';
  const [phase, setPhase] = useState<Phase>('idle');
  const [index, setIndex] = useState(0);
  const [sentence, setSentence] = useState(0);
  const [voiceMissing, setVoiceMissing] = useState(false);
  const token = useRef(0);
  const pos = useRef({ index: 0, sentence: 0 });
  const orderRef = useRef(order);
  const voicesRef = useRef(voices);
  orderRef.current = order;
  voicesRef.current = voices;

  const chunksFor = (i: number): string[] => {
    const s = orderRef.current[i];
    return s ? [`${s.agent.display_name}.`, ...sentencesOf(s.briefing.spoken_script)] : [];
  };

  const place = (i: number, k: number) => {
    pos.current = { index: i, sentence: k };
    setIndex(i);
    setSentence(k);
  };

  const speakFrom = (i: number, k: number) => {
    const t = ++token.current;
    const seat = orderRef.current[i];
    if (!seat) {
      stopBoardVoice();
      setPhase('done');
      return;
    }
    const chunks = chunksFor(i);
    if (k >= chunks.length) {
      place(i, chunks.length);
      setPhase('reply');
      return;
    }
    place(i, k);
    setPhase('speaking');
    const ok = speakAs(seat.agent, voicesRef.current[seat.agent.key] ?? null, chunks[k], () => {
      if (token.current === t) speakFrom(i, k + 1);
    });
    if (!ok) {
      // No voice (old app build, a browser without speech, or a live call): read it on screen.
      token.current++;
      setVoiceMissing(true);
      place(i, chunks.length);
      setPhase('reply');
    }
  };

  const halt = (next: Phase) => {
    token.current++;
    stopBoardVoice();
    setPhase(next);
  };

  useEffect(
    () => () => {
      token.current++;
      stopBoardVoice();
    },
    [],
  );

  return {
    phase,
    index,
    sentence,
    voiceMissing,
    start: (i = 0) => speakFrom(i, 0),
    pause: () => halt('paused'),
    resume: () => speakFrom(pos.current.index, pos.current.sentence),
    skip: () => {
      stopBoardVoice();
      speakFrom(pos.current.index + 1, 0);
    },
    next: () => speakFrom(pos.current.index + 1, 0),
    stop: () => halt('idle'),
    /** He started talking: stop the voice, stay on this agent, open the reply. */
    interrupt: () => {
      if (phase === 'speaking' || phase === 'answering') halt('reply');
      else if (phase === 'paused') setPhase('reply');
    },
    speakAnswer: (seat: Seat, text: string) => {
      const t = ++token.current;
      setPhase('answering');
      const ok = speakAs(seat.agent, voicesRef.current[seat.agent.key] ?? null, text, () => {
        if (token.current === t) setPhase('reply');
      });
      if (!ok) setPhase('reply');
    },
    /** Show one agent without speaking (a seat tapped outside a meeting). */
    show: (i: number) => {
      token.current++;
      stopBoardVoice();
      place(i, 0);
      setPhase('idle');
    },
  };
}

export default function BoardroomScreen() {
  const gate = useAdminOnlyScreen();
  const live = useAssistantCallGuard();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [load, setLoad] = useState<BoardLoad | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [voices, setVoices] = useState<Record<string, string | null>>({});
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [memoryFor, setMemoryFor] = useState<BoardAgent | 'board' | null>(null);
  const [talkTo, setTalkTo] = useState<LiveTalkTarget>(null);
  const talkLive = (a: { key: string; display_name: string }) => {
    if (inMeeting) meeting.stop();
    setTalkTo({ key: a.key, name: a.display_name });
  };
  const [showSettings, setShowSettings] = useState(false);

  const refresh = useCallback(async () => {
    const r = await fetchBoard();
    setLoad(r);
    if (r.status === 'ok') setVoices(await assignVoices(r.agents));
  }, []);

  useEffect(() => {
    void loadAssistantSettings();
    void refresh();
  }, [refresh]);

  const ok = load?.status === 'ok' ? load : null;
  const agents = ok?.agents ?? [];
  const order: Seat[] = agents.filter((a) => ok?.briefings[a.key]).map((a) => ({ agent: a, briefing: ok!.briefings[a.key] }));
  const meeting = useMeeting(order, voices);
  const inMeeting = meeting.phase !== 'idle' && meeting.phase !== 'done';

  // A phone call takes the audio: pause the meeting.
  const pauseMeeting = meeting.pause;
  const talking = meeting.phase === 'speaking' || meeting.phase === 'answering';
  useEffect(() => {
    if (live && talking) pauseMeeting();
  }, [live, talking, pauseMeeting]);

  if (gate.phase === 'loading' || gate.blocked) {
    return (
      <View style={styles.center}>
        <Stack.Screen options={{ title: 'Boardroom' }} />
        <ActivityIndicator color={colors.accentPrimary} />
      </View>
    );
  }

  const current: Seat | null = inMeeting || meeting.phase === 'done'
    ? order[Math.min(meeting.index, order.length - 1)] ?? null
    : focusKey
      ? (order.find((s) => s.agent.key === focusKey) ?? null)
      : (order[0] ?? null);
  const focusAgent = agents.find((a) => a.key === focusKey) ?? current?.agent ?? null;
  const columns = width >= 900 ? 6 : 3;

  const onSeat = (a: BoardAgent) => {
    const i = order.findIndex((s) => s.agent.key === a.key);
    setFocusKey(a.key);
    if (i < 0) return;
    if (inMeeting) meeting.start(i);
    else meeting.show(i);
  };

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}>
      <Stack.Screen
        options={{
          title: 'Boardroom',
          headerRight: () => (
            <View style={styles.headerButtons}>
              <HeaderIcon icon="call-outline" label="Talk live with the Chief of Staff" onPress={() => talkLive(CHIEF_OF_STAFF)} />
              <HeaderIcon icon="bookmarks-outline" label="Whole-board memory" onPress={() => setMemoryFor('board')} />
              <HeaderIcon icon="options-outline" label="Boardroom settings" onPress={() => setShowSettings((v) => !v)} />
            </View>
          ),
        }}
      />

      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void refresh().finally(() => setRefreshing(false));
            }}
          />
        }>
        {showSettings ? <SettingsPanel agents={agents} voices={voices} /> : null}

        {load === null ? <ActivityIndicator color={colors.accentPrimary} style={styles.loading} /> : null}
        {load?.status === 'unavailable' ? <EmptyState icon="cloud-offline" title="The Boardroom did not load" body={load.message} action={{ label: 'Try again', onPress: () => void refresh() }} /> : null}

        {ok ? (
          <>
            <View style={styles.intro}>
              <AppText variant="title">{ok.isToday ? `${formatMeetingDate(ok.date!)}` : 'Boardroom'}</AppText>
              <AppText variant="caption" color={colors.textSecondary}>
                Meeting weekdays at {MEETING_TIME_LABEL}. The board does its homework at {HOMEWORK_TIME_LABEL}.
              </AppText>
            </View>

            {!ok.isToday ? (
              <Card style={styles.banner}>
                <Ionicons name="time-outline" size={20} color={colors.accentBrass} />
                <AppText variant="caption" style={styles.flex}>
                  {ok.date
                    ? `Today's briefings are not in yet — the homework runs at ${HOMEWORK_TIME_LABEL} on weekdays. Showing ${formatMeetingDate(ok.date)}.`
                    : `No briefings yet. The homework runs at ${HOMEWORK_TIME_LABEL} on weekdays (docs/BOARDROOM.md has the setup); the first meeting follows at ${MEETING_TIME_LABEL}.`}
                </AppText>
              </Card>
            ) : null}
            {live ? (
              <Card style={styles.banner}>
                <Ionicons name="call" size={18} color={colors.success} />
                <AppText variant="caption" style={styles.flex}>
                  A call is on — the board is quiet until it ends.
                </AppText>
              </Card>
            ) : null}
            {meeting.voiceMissing ? (
              <Card style={styles.banner}>
                <Ionicons name="volume-mute" size={18} color={colors.textMuted} />
                <AppText variant="caption" style={styles.flex}>
                  {speechOutputSupported() ? 'The voice could not start — read the briefing below.' : 'This device or app build has no speech voice — read the briefing below.'}
                </AppText>
              </Card>
            ) : null}

            <View style={styles.seats}>
              {agents.map((a) => (
                <View key={a.key} style={{ width: `${100 / columns}%`, padding: 4 }}>
                  <AgentSeat
                    agent={a}
                    status={ok.briefings[a.key] ? (ok.isToday ? 'briefed' : 'old') : 'none'}
                    active={current?.agent.key === a.key || (!current && focusAgent?.key === a.key)}
                    onPress={() => onSeat(a)}
                  />
                </View>
              ))}
            </View>

            {current ? (
              <AgentPanel
                seat={current}
                phase={inMeeting ? meeting.phase : 'idle'}
                sentence={inMeeting ? meeting.sentence - 1 : -1}
                onMemory={() => setMemoryFor(current.agent)}
                onTalk={() => talkLive(current.agent)}
                onPlay={() => meeting.start(order.indexOf(current))}
              />
            ) : focusAgent ? (
              <Card style={styles.panel}>
                <AppText variant="heading">{focusAgent.display_name}</AppText>
                <AppText variant="caption" color={colors.textSecondary}>
                  {focusAgent.brief}
                </AppText>
                <AppText variant="caption" color={colors.textMuted}>
                  No report from this seat yet.
                </AppText>
                <View style={styles.row}>
                  <Button label="Talk live" icon="call" variant="primary" size="sm" onPress={() => talkLive(focusAgent)} />
                  <Button label="Memory" icon="bookmark-outline" variant="secondary" size="sm" onPress={() => setMemoryFor(focusAgent)} />
                </View>
              </Card>
            ) : null}

            {current ? (
              <ReplyPanel
                key={current.agent.key}
                seat={current}
                onInterrupt={meeting.interrupt}
                onAnswer={(text) => meeting.speakAnswer(current, text)}
                answering={meeting.phase === 'answering'}
              />
            ) : null}
          </>
        ) : null}
      </ScrollView>

      {ok && order.length ? (
        <View style={[styles.dock, { paddingBottom: Math.max(insets.bottom, spacing.sm) }]}>
          <MeetingControls
            phase={meeting.phase}
            nextName={order[meeting.index + 1]?.agent.display_name ?? null}
            disabled={live}
            onStart={() => {
              tapMedium();
              stopAll();
              meeting.start(0);
            }}
            onPause={meeting.pause}
            onResume={meeting.resume}
            onSkip={meeting.skip}
            onNext={meeting.next}
            onStop={meeting.stop}
          />
        </View>
      ) : null}

      <MemorySheet agent={memoryFor} onClose={() => setMemoryFor(null)} />
      <LiveTalk target={talkTo} onClose={() => setTalkTo(null)} />
    </KeyboardAvoidingView>
  );
}

// ---------------------------------------------------------------- pieces

function HeaderIcon({ icon, label, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={8} style={styles.headerIcon}>
      <Ionicons name={icon} size={22} color={colors.textPrimary} />
    </Pressable>
  );
}

function AgentPanel({
  seat,
  phase,
  sentence,
  onMemory,
  onTalk,
  onPlay,
}: {
  seat: Seat;
  phase: Phase;
  sentence: number;
  onMemory: () => void;
  onTalk: () => void;
  onPlay: () => void;
}) {
  const { agent, briefing } = seat;
  const sentences = sentencesOf(briefing.spoken_script);
  return (
    <Card style={styles.panel}>
      <View style={styles.panelTop}>
        <AgentAvatar agent={agent} size={48} active={phase === 'speaking'} />
        <View style={styles.flex}>
          <AppText variant="heading">{agent.display_name}</AppText>
          <AppText variant="caption" color={colors.textSecondary}>
            {agent.role} · {formatMeetingDate(briefing.meeting_date)}
          </AppText>
        </View>
        {phase === 'speaking' ? <Ionicons name="volume-high" size={22} color={colors.accentPrimary} /> : null}
      </View>
      <AppText variant="bodyStrong">{briefing.headline}</AppText>
      {briefing.cards.length ? (
        <View style={styles.cards}>
          {briefing.cards.map((c, i) => (
            <BriefingCardView key={`${c.title}-${i}`} card={c} />
          ))}
        </View>
      ) : null}
      <View style={styles.script}>
        <AppText>
          {sentences.map((s, i) => (
            <AppText key={i} color={i === sentence ? colors.textPrimary : colors.textSecondary} variant={i === sentence ? 'bodyStrong' : 'body'}>
              {s}{' '}
            </AppText>
          ))}
        </AppText>
      </View>
      <View style={styles.row}>
        {phase === 'idle' ? <Button label="Play this report" icon="play" variant="secondary" size="sm" onPress={onPlay} /> : null}
        <Button label="Talk live" icon="call" variant="primary" size="sm" onPress={onTalk} />
        <Button label="Memory" icon="bookmark-outline" variant="ghost" size="sm" onPress={onMemory} />
      </View>
    </Card>
  );
}

function ReplyPanel({
  seat,
  onInterrupt,
  onAnswer,
  answering,
}: {
  seat: Seat;
  onInterrupt: () => void;
  onAnswer: (text: string) => void;
  answering: boolean;
}) {
  const a = useAssistant();
  const [text, setText] = useState('');
  const [scope, setScope] = useState<'agent' | 'board'>('agent');
  const [kind, setKind] = useState<MemoryKind>('preference');
  const [busy, setBusy] = useState<'memory' | 'task' | 'question' | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [answer, setAnswer] = useState<string | null>(null);
  const canListen = voiceInputAvailable();
  const listening = a.phase === 'listening';
  const name = seat.agent.display_name;

  const finish = (r: { ok: boolean; message?: string }, okText: string) => {
    setBusy(null);
    if (r.ok) {
      success();
      setNote({ ok: true, text: okText });
      setText('');
    } else {
      warn();
      setNote({ ok: false, text: r.message ?? 'Something went wrong.' });
    }
  };

  const ask = async () => {
    const q = text.trim();
    if (!q) return;
    setBusy('question');
    setNote(null);
    setAnswer(null);
    const r = await askBoard({ agentKey: seat.agent.key, text: q, meetingDate: todayCentral() });
    setBusy(null);
    setAnswer(r.answer);
    setText('');
    if (r.capped || r.notConfigured || !r.ok) warn();
    onAnswer(r.answer);
  };

  return (
    <Card style={styles.panel}>
      <AppText variant="heading">Reply to {name}</AppText>
      <AppText variant="caption" color={colors.textSecondary}>
        {canListen ? 'Hold the mic and talk, or type.' : 'Type your reply.'} Then choose what to do with it.
      </AppText>
      <TextInput
        value={listening ? a.transcript : text}
        onChangeText={(t) => {
          setText(t);
          setNote(null);
        }}
        editable={!listening}
        placeholder={listening ? 'Listening…' : `e.g. "Only flag invoices over 30 days" or "Why is DC-26045 late?"`}
        placeholderTextColor={colors.textMuted}
        multiline
        style={[styles.input, listening && styles.inputLive]}
        accessibilityLabel={`Reply to ${name}`}
      />
      {a.error && !listening ? (
        <Pressable onPress={clearAssistantError}>
          <AppText variant="caption" color={colors.danger}>
            {a.error}
          </AppText>
        </Pressable>
      ) : null}
      {canListen ? (
        <Pressable
          onPressIn={() => {
            onInterrupt();
            tapMedium();
            clearAssistantError();
            void beginListening((heard) => setText((prev) => (prev.trim() ? `${prev.trim()} ${heard}` : heard)));
          }}
          onPressOut={() => {
            tapLight();
            finishListening();
          }}
          accessibilityRole="button"
          accessibilityLabel="Hold to talk"
          style={({ pressed }) => [styles.mic, listening && styles.micLive, pressed && !listening && styles.pressed]}>
          <Ionicons name={listening ? 'mic' : 'mic-outline'} size={24} color={listening ? colors.white : colors.textOnAction} />
          <AppText variant="bodyStrong" color={listening ? colors.white : colors.textOnAction}>
            {listening ? 'Let go when done' : 'Hold to talk'}
          </AppText>
        </Pressable>
      ) : null}

      <View style={styles.chips}>
        <Chip label={`Just ${name}`} selected={scope === 'agent'} tone="olive" onPress={() => setScope('agent')} />
        <Chip label="Whole board" selected={scope === 'board'} tone="olive" onPress={() => setScope('board')} />
        {MEMORY_KINDS.map((k) => (
          <Chip key={k.kind} label={k.label} selected={kind === k.kind} onPress={() => setKind(k.kind)} />
        ))}
      </View>
      <View style={styles.actions}>
        <Button
          label="Save as memory"
          icon="bookmark"
          size="sm"
          disabled={!text.trim() || listening}
          loading={busy === 'memory'}
          onPress={() => {
            setBusy('memory');
            void replyAsMemory({ agentKey: scope === 'board' ? 'board' : seat.agent.key, text, kind, source: 'meeting', meetingDate: todayCentral() }).then((r) =>
              finish(r, scope === 'board' ? 'The whole board will remember that.' : `${name} will remember that.`),
            );
          }}
        />
        <Button
          label="Make a task"
          icon="checkbox"
          variant="secondary"
          size="sm"
          disabled={!text.trim() || listening}
          loading={busy === 'task'}
          onPress={() => {
            setBusy('task');
            void replyAsTask({ agentKey: seat.agent.key, agentName: name, text, meetingDate: todayCentral() }).then((r) => finish(r, 'Task added to your list.'));
          }}
        />
        <Button
          label="Ask a follow-up"
          icon="help-circle"
          variant="secondary"
          size="sm"
          disabled={!text.trim() || listening || answering}
          loading={busy === 'question'}
          onPress={() => void ask()}
        />
      </View>
      {note ? (
        <AppText variant="caption" color={note.ok ? colors.success : colors.danger}>
          {note.text}
        </AppText>
      ) : null}
      {answer ? (
        <View style={styles.answer}>
          <AgentAvatar agent={seat.agent} size={28} active={answering} />
          <AppText style={styles.flex}>{answer}</AppText>
        </View>
      ) : null}
    </Card>
  );
}

function MeetingControls({
  phase,
  nextName,
  disabled,
  onStart,
  onPause,
  onResume,
  onSkip,
  onNext,
  onStop,
}: {
  phase: Phase;
  nextName: string | null;
  disabled: boolean;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onSkip: () => void;
  onNext: () => void;
  onStop: () => void;
}) {
  if (phase === 'idle' || phase === 'done') {
    return (
      <Button
        label={phase === 'done' ? 'Meeting over — start again' : 'Start meeting'}
        icon="people"
        size="lg"
        fullWidth
        disabled={disabled}
        onPress={onStart}
      />
    );
  }
  return (
    <View style={styles.controls}>
      {phase === 'speaking' ? <Button label="Pause" icon="pause" variant="secondary" onPress={onPause} /> : null}
      {phase === 'paused' ? <Button label="Resume" icon="play" onPress={onResume} disabled={disabled} /> : null}
      {phase === 'reply' || phase === 'answering' ? (
        <Button label={nextName ? `Next: ${nextName}` : 'Finish'} icon={nextName ? 'play-forward' : 'checkmark'} onPress={onNext} disabled={disabled && !!nextName} />
      ) : (
        <Button label="Skip" icon="play-skip-forward" variant="secondary" onPress={onSkip} />
      )}
      <Button label="Stop" icon="stop" variant="ghost" onPress={onStop} />
    </View>
  );
}

function SettingsPanel({ agents, voices }: { agents: BoardAgent[]; voices: Record<string, string | null> }) {
  const [status, setStatus] = useState<BoardStatus | null | undefined>(undefined);
  const [cap, setCap] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void fetchBoardStatus().then((s) => {
      if (!alive) return;
      setStatus(s);
      if (s?.monthlyCap != null) setCap(String(s.monthlyCap));
    });
    return () => {
      alive = false;
    };
  }, []);
  return (
    <Card style={styles.panel}>
      <AppText variant="heading">Boardroom settings</AppText>
      <AppText variant="section" color={colors.textSecondary}>
        Live follow-up questions (Claude API)
      </AppText>
      {status === undefined ? <ActivityIndicator color={colors.accentPrimary} /> : null}
      {status === null ? (
        <AppText variant="caption" color={colors.textSecondary}>
          Could not reach the assistant function — it may not be deployed yet.
        </AppText>
      ) : null}
      {status ? (
        <AppText variant="caption">
          {status.configured ? `On (${status.model ?? 'Claude'}).` : 'Off — the ANTHROPIC_API_KEY secret is not set yet.'}
          {status.spentThisMonth != null ? ` About $${status.spentThisMonth.toFixed(2)} used this month of the $${(status.monthlyCap ?? 50).toFixed(0)} cap.` : ''}
        </AppText>
      ) : null}
      <View style={styles.row}>
        <AppText>Monthly cap $</AppText>
        <TextInput value={cap} onChangeText={setCap} keyboardType="decimal-pad" style={[styles.input, styles.capInput]} accessibilityLabel="Monthly cap in dollars" />
        <Button
          label="Save"
          size="sm"
          onPress={() => {
            void setMonthlyCap(Number(cap)).then((r) => setMsg(r.ok ? 'Saved.' : r.message));
          }}
        />
      </View>
      {msg ? (
        <AppText variant="caption" color={colors.textSecondary}>
          {msg}
        </AppText>
      ) : null}
      <AppText variant="section" color={colors.textSecondary}>
        Voices
      </AppText>
      <AppText variant="caption" color={colors.textSecondary}>
        Each seat gets its own built-in voice. Speed follows the Jarvis speed setting.
        {Platform.OS === 'ios' ? ' For better voices, download Enhanced or Premium English voices in iPhone Settings → Accessibility → Spoken Content → Voices.' : ''}
      </AppText>
      <View style={styles.chips}>
        {agents.map((a) => (
          <Chip
            key={a.key}
            label={`Hear ${a.display_name}`}
            icon="volume-medium"
            onPress={() => {
              stopBoardVoice();
              speakAs(a, voices[a.key] ?? null, `${a.display_name} here. Ready for the morning meeting.`, () => {});
            }}
          />
        ))}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surfaceAlt },
  flex: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceAlt },
  loading: { marginTop: spacing.xl },
  headerButtons: { flexDirection: 'row', gap: 16, paddingRight: Platform.OS === 'web' ? 12 : 0 },
  headerIcon: { padding: 2 },
  list: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xl, maxWidth: 960, width: '100%', alignSelf: 'center' },
  intro: { gap: 2 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  seats: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -4 },
  panel: { gap: spacing.sm },
  panelTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  cards: { gap: spacing.sm },
  script: { padding: spacing.sm + 2, borderRadius: radii.md, backgroundColor: colors.surfaceSunk },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  input: {
    minHeight: 80,
    maxHeight: 200,
    padding: 12,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    color: colors.textPrimary,
    fontSize: 16,
    textAlignVertical: 'top',
  },
  capInput: { minHeight: 40, width: 90, paddingVertical: 8 },
  inputLive: { borderColor: colors.danger, borderWidth: 2 },
  mic: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    minHeight: 56,
    borderRadius: radii.pill,
    backgroundColor: colors.sun,
  },
  micLive: { backgroundColor: colors.danger },
  pressed: { opacity: 0.75 },
  answer: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start', padding: spacing.sm, borderRadius: radii.md, backgroundColor: colors.oliveTint },
  dock: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  controls: { flexDirection: 'row', gap: spacing.sm, justifyContent: 'center', flexWrap: 'wrap' },
});

// A render error replaces only this screen; the header / tab bar stay.
export { ScreenErrorBoundary as ErrorBoundary } from '@/components/ScreenErrorBoundary';
