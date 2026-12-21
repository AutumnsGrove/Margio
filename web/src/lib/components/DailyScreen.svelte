<script lang="ts">
  import { ChevronLeft, ChevronRight, Plus } from '@lucide/svelte';

  import { parseCaptureEntries } from '../app/capture';
  import { addDays, formatDayHeading, monthCalendar, monthHeading } from '../app/daily';
  import type { InkSession } from '../app/session.svelte';
  import EditorPane from './EditorPane.svelte';

  let { session }: { session: InkSession } = $props();

  const entries = $derived(parseCaptureEntries(session.content));
  const heading = $derived(session.dailyDate ? formatDayHeading(session.dailyDate) : 'Today');
  const parts = $derived(session.dailyDate.split('-').map(Number));
  const year = $derived(parts[0] ?? 2026);
  const month = $derived(parts[1] ?? 1);
  const cells = $derived(monthCalendar(year, month));
  const monthTitle = $derived(monthHeading(year, month));
  const isToday = $derived(session.dailyDate === session.dailyToday);

  const journalDates = $derived.by(() => {
    const dates: string[] = [];
    for (const n of session.notes) {
      const m = /^Journal\/\d{4}\/(\d{4}-\d{2}-\d{2})\.md$/.exec(n.path);
      if (m && !dates.includes(m[1])) dates.push(m[1]);
    }
    return dates;
  });

  const shortDay = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });

  function dayLabel(date: string): string {
    const [y, m, d] = date.split('-').map(Number);
    return shortDay.format(new Date(Date.UTC(y, m - 1, d)));
  }

  function goDay(delta: number): void {
    if (!session.dailyDate) return;
    void session.openDaily(addDays(session.dailyDate, delta));
  }
</script>

<section class="daily" aria-label="Today">
  <div class="daily-head">
    <button class="btn sm icon" type="button" aria-label="Previous day" onclick={() => goDay(-1)}>
      <ChevronLeft size={18} aria-hidden="true" />
    </button>
    <h1>{heading}</h1>
    <button
      class="btn sm icon"
      type="button"
      aria-label="Next day"
      disabled={isToday}
      onclick={() => goDay(1)}
    >
      <ChevronRight size={18} aria-hidden="true" />
    </button>
  </div>
  <p class="faint daily-path">{session.currentPath ?? ''}</p>

  <div class="dgrid">
    <div class="dcol">
      <section class="card" aria-label="Captured today">
        <h2>Captured today</h2>
        {#if entries.length === 0}
          <p class="faint">No capture lines yet.</p>
        {:else}
          <div class="timeline">
            {#each entries as e, i (i)}
              <div class="entry">
                <time>{e.time}</time>
                <span>{e.text}</span>
              </div>
            {/each}
          </div>
        {/if}
        <button class="btn accent" type="button" onclick={() => session.openCapture('today')}>
          <Plus size={15} aria-hidden="true" />
          Add to today
        </button>
      </section>

      <section class="card" aria-label="Body">
        <h2>Body</h2>
        <div class="daily-editor">
          <EditorPane {session} />
        </div>
      </section>
    </div>

    <aside class="card cal-card" aria-label={monthTitle}>
      <h2>{monthTitle}</h2>
      <div class="cal">
        {#each ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as label, i (i)}
          <span class="dn" aria-hidden="true">{label}</span>
        {/each}
        {#each cells as cell, i (i)}
          {#if cell.date}
            <button
              type="button"
              aria-label={dayLabel(cell.date)}
              aria-current={cell.date === session.dailyDate ? 'date' : undefined}
              class:has={journalDates.includes(cell.date)}
              class:today={cell.date === session.dailyToday}
              onclick={() => void session.openDaily(cell.date as string)}
            >
              {cell.day}
            </button>
          {:else}
            <span class="blank" aria-hidden="true"></span>
          {/if}
        {/each}
      </div>
      <p class="faint">
        A dot means a note exists. Today's file is created on the first write. The day starts at
        {#if session.dailySettings.day_start === 0}midnight{:else}{session.dailySettings.day_start} am{/if}
        in your home time zone.
      </p>
    </aside>
  </div>
</section>
