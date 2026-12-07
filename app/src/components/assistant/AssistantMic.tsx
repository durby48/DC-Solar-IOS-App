import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors } from '@/constants/theme';
import {
  beginListening,
  clearAssistantError,
  finishListening,
  loadAssistantSettings,
  stopAll,
  useAssistant,
  voiceInputAvailable,
} from '@/lib/assistantSession';
import { tapLight, tapMedium } from '@/lib/haptics';

/**
 * The floating assistant mic (build 43, 2026-12-07) — admins, bottom-right on
 * every screen, part of the FAB stack in components/KeypadFab.
 *
 *   HOLD   → listen (live transcript in a bubble beside it)
 *   LET GO → the words land in Jarvis's text box and the Jarvis screen opens,
 *            where "Ask Claude" / "Send to Claude Code" hand them to the
 *            Claude app (no Anthropic API, no server call — 2026-12-07 rework)
 *   TAP    → open the Jarvis screen (or, while it listens/talks, stop it)
 *
 * On a build without speech recognition (builds 38–42, the web) a press just
 * opens the assistant screen, which has the text box.
 */

const HOLD_MS = 280;

export function AssistantMic({ bottom, size }: { bottom: number; size: number }) {
  const a = useAssistant();
  const pressedAt = useRef(0);
  const holding = useRef(false);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    void loadAssistantSettings();
  }, []);

  const canListen = voiceInputAvailable();

  const onPressIn = () => {
    pressedAt.current = Date.now();
    holding.current = false;
    if (!canListen || a.phase === 'speaking') return;
    holdTimer.current = setTimeout(() => {
      holding.current = true;
      tapMedium();
      clearAssistantError();
      void beginListening(() => router.push('/assistant' as never));
    }, HOLD_MS);
  };

  const onPressOut = () => {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    if (holding.current) {
      holding.current = false;
      tapLight();
      finishListening();
      return;
    }
    // A tap.
    if (a.phase === 'speaking' || a.phase === 'listening') {
      stopAll();
      return;
    }
    router.push('/assistant' as never);
  };

  let bubble: string | null = null;
  if (a.phase === 'listening') bubble = a.transcript || 'Listening…';
  else if (a.error) bubble = a.error;

  const background = a.phase === 'listening' ? colors.danger : a.phase === 'speaking' ? colors.accentLink : colors.sun;
  const iconColor = a.phase === 'idle' ? colors.textOnAction : '#fff';
  const icon = a.phase === 'speaking' ? 'stop' : a.phase === 'listening' ? 'mic' : 'mic-outline';

  return (
    <View pointerEvents="box-none" style={[styles.layer, { bottom }]}>
      {bubble ? (
        <Pressable
          onPress={() => {
            clearAssistantError();
            router.push('/assistant' as never);
          }}
          style={[styles.bubble, a.error && a.phase === 'idle' ? styles.bubbleError : null]}
          accessibilityRole="button"
          accessibilityLabel="Open Jarvis">
          <Text style={styles.bubbleText} numberOfLines={4}>
            {bubble}
          </Text>
        </Pressable>
      ) : null}
      <Pressable
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        delayLongPress={HOLD_MS}
        accessibilityRole="button"
        accessibilityLabel={canListen ? 'Jarvis. Hold to talk, tap to open.' : 'Open Jarvis'}
        hitSlop={6}
        style={({ pressed }) => [
          styles.button,
          { width: size, height: size, borderRadius: size / 2, backgroundColor: background },
          pressed && a.phase === 'idle' ? styles.pressed : null,
        ]}>
        <Ionicons name={icon} size={24} color={iconColor} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { position: 'absolute', right: 16, zIndex: 151, flexDirection: 'row', alignItems: 'center', gap: 10 },
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 8,
  },
  pressed: { opacity: 0.75, transform: [{ scale: 1.08 }] },
  bubble: {
    maxWidth: 250,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 14,
    backgroundColor: colors.surfaceInverse,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 6,
  },
  bubbleError: { backgroundColor: colors.danger },
  bubbleText: { color: colors.textInverse, fontSize: 14, lineHeight: 19 },
});
