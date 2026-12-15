/**
 * The live call itself — WEB ONLY (app.dcsolarkc.com, and the phone's WebView
 * via /voice-call). Opens an ElevenLabs WebRTC session with a token from the
 * voice-token function and shows who is talking plus a running transcript.
 * The phone build gets LiveCallView.native.tsx (a stub): the native app never
 * bundles @elevenlabs/client.
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import { Conversation, type VoiceConversation } from '@elevenlabs/client';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { AppText, Button } from '@/components/ui';
import { colors, radii, spacing } from '@/constants/theme';
import type { LiveLine, LiveStatus } from '@/lib/liveVoice';

export function LiveCallView({
  token,
  agentName,
  onEnded,
}: {
  token: string;
  agentName: string;
  onEnded: (reason: string) => void;
}) {
  const [status, setStatus] = useState<LiveStatus>('starting');
  const [mode, setMode] = useState<'speaking' | 'listening'>('listening');
  const [muted, setMuted] = useState(false);
  const [lines, setLines] = useState<LiveLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const conv = useRef<VoiceConversation | null>(null);
  const ended = useRef(false);
  const scroll = useRef<ScrollView>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        setStatus('error');
        setError('The microphone is blocked. Allow it for this page and try again.');
        return;
      }
      try {
        const c = (await Conversation.startSession({
          conversationToken: token,
          connectionType: 'webrtc',
          textOnly: false,
          onConnect: () => setStatus('connected'),
          onModeChange: ({ mode: m }) => setMode(m),
          onMessage: ({ role, message }) => {
            if (!message?.trim()) return;
            setLines((prev) => [...prev, { role, text: message }].slice(-60));
          },
          onError: (message) => setError(message || 'Something went wrong on the call.'),
          onDisconnect: (d) => {
            setStatus('ended');
            if (!ended.current) {
              ended.current = true;
              onEnded(d.reason);
            }
          },
        })) as VoiceConversation;
        if (cancelled) {
          void c.endSession();
          return;
        }
        conv.current = c;
      } catch (e) {
        setStatus('error');
        setError(e instanceof Error ? e.message : 'Could not connect the call.');
      }
    })();
    return () => {
      cancelled = true;
      ended.current = true;
      void conv.current?.endSession();
      conv.current = null;
    };
    // The token is single-use: one session per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    scroll.current?.scrollToEnd({ animated: true });
  }, [lines.length]);

  const hangUp = () => {
    ended.current = true;
    void conv.current?.endSession();
    conv.current = null;
    setStatus('ended');
    onEnded('user');
  };

  const toggleMute = () => {
    const next = !muted;
    conv.current?.setMicMuted(next);
    setMuted(next);
  };

  const label =
    status === 'starting'
      ? `Connecting to ${agentName}...`
      : status === 'error'
        ? 'Call could not start'
        : status === 'ended'
          ? 'Call ended'
          : mode === 'speaking'
            ? `${agentName} is talking`
            : muted
              ? 'Your mic is muted'
              : 'Listening to you';

  return (
    <View style={styles.wrap}>
      <View style={[styles.orb, status === 'connected' && mode === 'speaking' ? styles.orbSpeaking : null]}>
        <Ionicons
          name={status === 'connected' ? (mode === 'speaking' ? 'volume-high' : muted ? 'mic-off' : 'mic') : 'call'}
          size={40}
          color={colors.textOnDark}
        />
      </View>
      <AppText variant="heading" align="center">
        {label}
      </AppText>
      {error ? (
        <AppText variant="caption" color={colors.danger} align="center">
          {error}
        </AppText>
      ) : null}
      <ScrollView ref={scroll} style={styles.transcript} contentContainerStyle={styles.transcriptBody}>
        {lines.length === 0 ? (
          <AppText variant="caption" color={colors.textMuted} align="center">
            Just talk. You can interrupt any time.
          </AppText>
        ) : (
          lines.map((l, i) => (
            <View key={i} style={[styles.bubble, l.role === 'user' ? styles.mine : styles.theirs]}>
              <AppText variant="caption" color={colors.textMuted}>
                {l.role === 'user' ? 'You' : agentName}
              </AppText>
              <AppText>{l.text}</AppText>
            </View>
          ))
        )}
      </ScrollView>
      <View style={styles.row}>
        {status === 'connected' ? (
          <Button label={muted ? 'Unmute' : 'Mute'} icon={muted ? 'mic' : 'mic-off'} variant="secondary" onPress={toggleMute} />
        ) : null}
        <Button label={status === 'connected' || status === 'starting' ? 'End call' : 'Close'} icon="call" variant="danger" onPress={hangUp} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: 'stretch', gap: spacing.md, padding: spacing.md },
  orb: {
    alignSelf: 'center',
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: colors.oliveMid,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.md,
  },
  orbSpeaking: { backgroundColor: colors.accentPrimary, transform: [{ scale: 1.08 }] },
  transcript: { flex: 1, borderRadius: radii.md, backgroundColor: colors.surfaceSunk },
  transcriptBody: { padding: spacing.md, gap: spacing.sm },
  bubble: { borderRadius: radii.sm, padding: spacing.sm, maxWidth: '88%', gap: 2 },
  mine: { alignSelf: 'flex-end', backgroundColor: colors.skySoft },
  theirs: { alignSelf: 'flex-start', backgroundColor: colors.surface },
  row: { flexDirection: 'row', justifyContent: 'center', gap: spacing.md, paddingBottom: spacing.sm },
});
