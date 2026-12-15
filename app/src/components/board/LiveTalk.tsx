/**
 * "Talk live" sheet — WEB (app.dcsolarkc.com). Gets a token for the seat and
 * runs the call right here in the page. The phone uses LiveTalk.native.tsx.
 */

import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, StyleSheet, View } from 'react-native';

import { LiveCallView } from '@/components/board/LiveCallView';
import { AppText, Button } from '@/components/ui';
import { colors, spacing } from '@/constants/theme';
import { stopBoardVoice } from '@/lib/boardVoice';
import { fetchVoiceToken } from '@/lib/liveVoice';

export type LiveTalkTarget = { key: string; name: string } | null;

export function LiveTalk({ target, onClose }: { target: LiveTalkTarget; onClose: () => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setToken(null);
    setError(null);
    if (!target) return;
    stopBoardVoice();
    let live = true;
    void fetchVoiceToken(target.key).then((r) => {
      if (!live) return;
      if (r.ok) setToken(r.token);
      else setError(r.message);
    });
    return () => {
      live = false;
    };
  }, [target]);

  return (
    <Modal visible={!!target} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <AppText variant="title" align="center">
            {target?.name ?? ''}
          </AppText>
          {token && target ? (
            <LiveCallView token={token} agentName={target.name} onEnded={onClose} />
          ) : error ? (
            <View style={styles.center}>
              <AppText color={colors.danger} align="center">
                {error}
              </AppText>
              <Button label="Close" variant="secondary" onPress={onClose} />
            </View>
          ) : (
            <View style={styles.center}>
              <ActivityIndicator color={colors.accentPrimary} />
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(18,51,36,0.45)', alignItems: 'center', justifyContent: 'center', padding: spacing.md },
  sheet: {
    width: '100%',
    maxWidth: 520,
    height: '86%',
    maxHeight: 720,
    backgroundColor: colors.surface,
    borderRadius: 24,
    paddingTop: spacing.lg,
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.lg },
});
