export function NavigationLoadingNotice({active=true,fallback=false}:{active?:boolean;fallback?:boolean}) {
  return (
    <div className="navigation-loading-notice" data-navigation-fallback={fallback || undefined} role="status" aria-live="polite" aria-atomic="true" hidden={!active}>
      <span className="navigation-loading-spinner" aria-hidden="true" />
      <span>読み込み中…</span>
    </div>
  );
}
