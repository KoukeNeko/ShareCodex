<script lang="ts">
  // A provider's or a product's badge: its initial on its brand's color.
  let { kind, size = 28 }: { kind: string; size?: number } = $props()

  const badges: Record<string, { mark: string; color: string }> = {
    anthropic: { mark: 'C', color: '#d97745' },
    openai: { mark: 'O', color: '#1d1d1f' },
    google: { mark: 'A', color: '#7c6cf0' },
    'claude-code': { mark: '✳', color: '#d97745' },
    codex: { mark: '◎', color: '#1d1d1f' },
    antigravity: { mark: 'A', color: '#7c6cf0' },
  }
  const badge = $derived(badges[kind] ?? { mark: kind.charAt(0).toUpperCase(), color: '#8e8e93' })
</script>

<span class="logo" style:background={badge.color} style:width="{size}px" style:height="{size}px" style:font-size="{Math.round(size * 0.43)}px" style:border-radius="{Math.round(size / 4)}px" aria-hidden="true">{badge.mark}</span>

<style>
  .logo { display: grid; place-items: center; flex: none; color: #fff; font-weight: 700; line-height: 1; }
</style>
