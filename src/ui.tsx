// The panel's shared visual language, so every tab reads the same: a hairline between sections, a
// coloured square and a semibold name in each section header, a muted count or note on its right,
// compact one-line rows indented under it, and thin bars for amounts.
import { atom, Box, IconButton, read, Row, Separator, set, Stack, Text } from 'orca'
import type { OrcaNode, Tone } from 'orca'

/** A small solid mark in a tone. Text, because a Box in a tone draws only a tinted outline. */
export function Dot({ tone, size = 'sm' }: { tone: Tone; size?: 'xs' | 'sm' }) {
  return (
    <Text size={size} tone={tone === 'neutral' ? undefined : tone} muted={tone === 'neutral'}>
      ●
    </Text>
  )
}

/** The coloured square in front of a section's name. */
export function Square({ tone }: { tone: Tone }) {
  return (
    <Text size="sm" tone={tone === 'neutral' ? undefined : tone} muted={tone === 'neutral'}>
      ■
    </Text>
  )
}

/** A thin bar filled to `percent`, in `tone`, on a neutral track. */
export function Bar({ percent, tone }: { percent: number; tone: Tone }) {
  const filled = Math.max(0, Math.min(100, Math.round(percent)))
  return (
    <Box direction="row" gap="xs" height={4}>
      {filled > 0 ? <Box width={`${filled}%`} height={4} radius="full" background={tone} border={tone} /> : null}
      {filled < 100 ? <Box grow height={4} radius="full" background="neutral" border="neutral" /> : null}
    </Box>
  )
}

/** Content indented under a section header, level with the header's name. */
export function Indented({ children }: { children?: OrcaNode }) {
  return (
    <Row gap="none" align="start">
      <Box width={20} shrink={false} />
      <Box grow minWidth={0} gap="xs">
        {children}
      </Box>
    </Row>
  )
}

/** A flat section: hairline, square, name, a muted note on the right, then its content. */
export function Section({
  title,
  tone = 'neutral',
  meta,
  children
}: {
  title: string
  tone?: Tone
  meta?: OrcaNode
  children?: OrcaNode
}) {
  return (
    <Stack gap="xs">
      <Separator />
      <Row gap="xs" align="center">
        <Square tone={tone} />
        <Box grow minWidth={0}>
          <Text size="sm" weight="semibold" truncate>
            {title}
          </Text>
        </Box>
        {typeof meta === 'string' ? (
          <Text size="xs" muted>
            {meta}
          </Text>
        ) : (
          (meta ?? null)
        )}
      </Row>
      <Indented>{children}</Indented>
    </Stack>
  )
}

const opened = atom<Record<string, boolean>>('ui.sections', {}, { persist: 'workspace' })

/** A section that folds like the Threads groups; whether it is open is kept per workspace. */
export function FoldSection({
  id,
  title,
  tone = 'neutral',
  meta,
  defaultOpen = false,
  children
}: {
  id: string
  title: string
  tone?: Tone
  meta?: string
  defaultOpen?: boolean
  children?: OrcaNode
}) {
  const open = read(opened)[id] ?? defaultOpen
  const flip = () => set(opened, { ...read(opened), [id]: !open })
  return (
    <Stack gap="xs">
      <Separator />
      <Row gap="xs" align="center">
        <IconButton
          icon={open ? 'collapse' : 'expand'}
          label={open ? `Fold ${title}` : `Unfold ${title}`}
          size="xs"
          variant="ghost"
          onPress={flip}
        />
        <Square tone={tone} />
        <Text size="sm" weight="semibold">
          {title}
        </Text>
        <Box grow minWidth={0}>
          <Text size="xs" muted truncate>
            {meta ?? ''}
          </Text>
        </Box>
      </Row>
      {open ? <Indented>{children}</Indented> : null}
    </Stack>
  )
}
