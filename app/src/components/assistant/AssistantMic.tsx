import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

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
 *   LET GO → send; the reply is spoken and shown for a few seconds
 *   TAP    → open the assistant screen (or, while it talks/thinks, stop it)
 *
 * On a build without speech recognition (builds 38–42, the web) a press just
 * opens the assistant screen, which has the text box.
 */

const HOLD_MS = 280;
const REPLY_SHOWN_MS = 7000;

export function AssistantMic({ bottom, size }: { bottom: number; size: number }) {
  const a = useAssistant();
  const pressedAt = useRef(0);
  const holding = useRef(false);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    void loadAssistantSettings();
  }, []);

  // Let the reply bubble fade out on its own.
  useEffect(() => {
    if (!a.lastReply) return;
    const t = setTimeout(() => setNow(Date.now()), REPLY_SHOWN_MS + 50);
    setNow(Date.now());
    return () => clearTimeout(t);
  }, [a.lastReply]);

  const canListen = voiceInputAvailable();

  const onPressIn = () => {
    pressedAt.current = Date.now();
    holding.current = false;
    if (!canListen || a.phase === 'speaking' || a.phase === 'thinking') return;
    holdTimer.current = setTimeout(() => {
      holding.current = true;
      tapMedium();
      clearAssistantError();
      void beginListening();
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
    if (a.phase === 'speaking' || a.phase === 'thinking' || a.phase === 'listening') {
      stopAll();
      return;
    }
    router.push('/assistant' as never);
  };

  const replyVisible = a.lastReply && now - a.lastReply.at < REPLY_SHOWN_MS && a.phase !== 'listening';
  let bubble: string | null = null;
  if (a.phase === 'listening') bubble = a.transcript || 'Listening…';
  else if (a.phase === 'thinking') bubble = 'Thinking…';
  else if (a.error) bubble = a.error;
  else if (replyVisible) bubble = a.lastReply!.text;

  const background =
    a.phase === 'listening' ? colors.danger : a.phase === 'speaking' ? colors.accentLink : a.phase === 'thinking' ? colors.surfaceInverse : colors.sun;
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
          accessibilityLabel="Open the assistant">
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
        accessibilityLabel={canListen ? 'Assistant. Hold to talk, tap to open.' : 'Open the assistant'}
        hitSlop={6}
        style={({ pressed }) => [
          styles.button,
          { width: size, height: size, borderRadius: size / 2, backgroundColor: background },
          pressed && a.phase === 'idle' ? styles.pressed : null,
        ]}>
        {a.phase === 'thinking' ? <ActivityIndicator color="#fff" /> : <Ionicons name={icon} size={24} color={iconColor} />}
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
