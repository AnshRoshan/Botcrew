import styles from "./WorkspaceOpening.module.css";

/** Decorative, non-interactive placeholders reserve the real shell's desktop and mobile slots. */
export function WorkspaceOpening() {
  return <div className={`workbench ${styles.opening}`}>
    <div className="iconrail" aria-hidden="true">
      <div className={`rail-logo ${styles.block}`} />
      <div className="rail-items">
        {Array.from({ length: 7 }, (_, i) => <div className="rail-btn" key={i}>
          <span className={`${styles.block} ${styles.square}`} />
          <span className={`rail-label ${styles.block} ${styles.railText}`} />
        </div>)}
      </div>
    </div>
    <div className="sidepanel" aria-hidden="true">
      <div className="sp-head"><span className={`${styles.block} ${styles.panelTitle}`} /></div>
      <div className={styles.panelItems}>
        {Array.from({ length: 4 }, (_, i) => <div className={styles.panelRow} key={i}>
          <span className={`${styles.block} ${styles.square}`} />
          <span className={`${styles.block} ${styles.panelText}`} />
        </div>)}
      </div>
    </div>
    <main className="sheet">
      <div className="sheet-bar"><p className={styles.status} role="status">Opening your workspace…</p></div>
      <div className={`sheet-body ${styles.content}`} aria-hidden="true">
        <div className={`${styles.block} ${styles.heading}`} />
        <div className={`${styles.block} ${styles.line}`} />
        <div className={styles.cards}>
          {Array.from({ length: 3 }, (_, i) => <div className={`${styles.block} ${styles.card}`} key={i} />)}
        </div>
      </div>
    </main>
  </div>;
}
