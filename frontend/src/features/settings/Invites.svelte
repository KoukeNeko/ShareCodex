<script lang="ts">
  import { Clipboard } from '@wailsio/runtime'
  import { Desktop, errorMessage, type Invite, type InviteInfo } from '../../lib/api'
  import { dateTime } from '../../lib/format'
  import { t } from '../../lib/i18n.svelte'

  // Join links that add another device for the viewer: a new one is shown
  // only when it is made, since the server keeps only a hash of it.
  let { now }: { now: Date } = $props()

  let invite = $state<Invite | null>(null)
  let invites = $state<InviteInfo[] | null>(null)
  let busy = $state(false)
  let copied = $state(false)
  let error = $state('')

  async function load() {
    try {
      invites = (await Desktop.Invites()) ?? []
    } catch (err) {
      error = errorMessage(err)
    }
  }
  $effect(() => {
    load()
  })

  async function run(action: () => Promise<void>) {
    busy = true
    error = ''
    try {
      await action()
      await load()
    } catch (err) {
      error = errorMessage(err)
    } finally {
      busy = false
    }
  }

  async function copy() {
    if (!invite) return
    try {
      await Clipboard.SetText(invite.link)
      copied = true
      setTimeout(() => (copied = false), 1500)
    } catch (err) {
      error = errorMessage(err)
    }
  }

  const status = (i: InviteInfo) =>
    i.used_at ? t('inviteUsed', { device: i.device_name || '—' }) : new Date(i.expires_at) <= now ? t('inviteExpired') : t('inviteExpires', { time: dateTime(i.expires_at) })
</script>

{#if error}<p class="error">{error}</p>{/if}

{#if invite}
  <section class="panel pad made">
    {#if invite.qr}<img class="qr" src={invite.qr} alt={t('joinLink')} width="120" height="120" />{/if}
    <div class="field">
      <input type="text" readonly value={invite.link} onfocus={(e) => e.currentTarget.select()} />
      <button onclick={copy}>{copied ? t('copied') : t('copy')}</button>
    </div>
    <p class="muted num">{t('inviteOnce', { time: dateTime(invite.expires_at) })}</p>
  </section>
{/if}

{#if (invites ?? []).length > 0}
  <div class="sec"><span>{t('joinLinks')}</span></div>
  <section class="panel rows num">
    {#each invites ?? [] as i (i.id)}
      <div class="r">
        <span class="k">{i.created_at ? t('inviteCreated', { time: dateTime(i.created_at) }) : t('joinLink')}<small>{status(i)}</small></span>
        {#if !i.used_at}
          <button class="link danger" disabled={busy} onclick={() => run(() => Desktop.DeleteInvite(i.id))}>{t('delete')}</button>
        {/if}
      </div>
    {/each}
  </section>
{/if}

<button class="primary full" disabled={busy} onclick={() => run(async () => { invite = await Desktop.CreateInvite() })}>{t('newJoinLink')}</button>

<style>
  p { margin: 0; }
  .made { display: grid; gap: 8px; }
  .qr { justify-self: center; width: 120px; height: 120px; padding: 6px; border-radius: 10px; background: #fff; box-shadow: 0 0 0 .5px rgb(0 0 0 / .12); image-rendering: pixelated; }
  .made p { font-size: 11.5px; }
  .field { display: flex; gap: 6px; }
  .field input { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; }
  .full { width: 100%; padding: 7px; }
</style>
