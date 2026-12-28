import { type StyleProp, StyleSheet, Text, type TextStyle } from 'react-native';

import { intakeColors } from '@/constants/theme';
import { intakeLines, isInquiry } from '@/lib/leadIntake';

/**
 * A lead's form, as a note (2026-12-28, Devon): the question in black, what
 * they answered in green. Anything that is not a website or Facebook inquiry,
 * such as a note somebody typed, is drawn exactly as it was written.
 */
export function IntakeText({
  body,
  style,
  numberOfLines,
}: {
  body: string;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  if (!isInquiry(body)) {
    return (
      <Text style={style} numberOfLines={numberOfLines} selectable>
        {body}
      </Text>
    );
  }
  return (
    <Text style={[style, styles.question]} numberOfLines={numberOfLines} selectable>
      {intakeLines(body).map((line, i) => (
        <Text key={i}>
          {i ? '\n' : ''}
          {line.question ? `${line.question}${/[?)]$/.test(line.question) ? ' ' : ': '}` : ''}
          <Text style={line.theirs && styles.answer}>{line.text}</Text>
        </Text>
      ))}
    </Text>
  );
}

const styles = StyleSheet.create({
  question: { color: intakeColors.question },
  answer: { color: intakeColors.answer, fontWeight: '700' },
});
