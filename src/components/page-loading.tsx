/** Shown while a page waits for the session and database. Each route's loading.tsx uses it. */
export function PageLoading({ label }: { label: string }) {
  return (
    <main id="main" tabIndex={-1} className="shell pb-[70px] pt-6 md:pt-[38px]" aria-busy="true">
      <p className="mb-[11px] h-5 w-40 rounded bg-line/70" />
      <p aria-hidden="true" className="text-[clamp(2rem,4.5vw,3rem)] font-bold leading-[1.08] tracking-[-.05em] text-muted/60">{label}</p>
      <div className="mt-[29px] h-48 rounded-[11px] border border-line bg-white" />
    </main>
  );
}
