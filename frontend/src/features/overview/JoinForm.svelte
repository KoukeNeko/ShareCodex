<script lang="ts">
  import { Desktop, errorMessage } from '../../lib/api'
  import { t } from '../../lib/i18n.svelte'

  let link = $state('')
  let busy = $state(false)
  let error = $state('')

  async function join(e: SubmitEvent) {
    e.preventDefault()
    busy = true
    error = ''
    try {
      await Desktop.Join(link.trim())
      link = ''
    } catch (err) {
      error = errorMessage(err)
    } finally {
      busy = false
    }
  }
</script>

<form onsubmit={join}>
  <div class="field">
    <input type="text" bind:value={link} placeholder={t('pasteLink')} spellcheck="false" autocomplete="off" />
    <button class="primary" type="submit" disabled={busy || link.trim() === ''}>{t('join')}</button>
  </div>
  {#if error}<p class="error">{error}</p>{/if}
</form>

<style>
  form { display: grid; gap: 6px; }
  .field { display: flex; gap: 6px; }
  .error { margin: 0; }
</style>
