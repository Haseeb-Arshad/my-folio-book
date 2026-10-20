import { useEffect, useState, type CSSProperties } from "react";
import { turning26Entries } from "../data/turning-26";
import styles from "../turning-26.css?url";

export function links() {
  return [{ rel: "stylesheet", href: styles }];
}

export function meta() {
  return [
    { title: "Turning 26 · Haseeb Arshad" },
    {
      name: "description",
      content: "A personal notebook. Thoughts, observations, and a little room to grow. By Haseeb Arshad.",
    },
    { name: "theme-color", content: "#f6f1e7" },
  ];
}

// Fixed values keep the server render and hydration identical. Negative delays
// put a few leaves in the air immediately instead of releasing a whole batch.
const leaves = [
  { x: 4, size: 32, duration: 47, delay: -8, drift: 64, turn: -28, type: "oak", color: "#aa6f46" },
  { x: 13, size: 23, duration: 58, delay: -37, drift: -38, turn: 42, type: "birch", color: "#b69552" },
  { x: 22, size: 36, duration: 52, delay: -20, drift: 87, turn: -54, type: "maple", color: "#ae7053" },
  { x: 31, size: 21, duration: 61, delay: -46, drift: -60, turn: 18, type: "birch", color: "#9a986d" },
  { x: 42, size: 28, duration: 49, delay: -13, drift: 40, turn: 56, type: "oak", color: "#be965d" },
  { x: 54, size: 25, duration: 56, delay: -33, drift: -47, turn: -38, type: "maple", color: "#b8875e" },
  { x: 65, size: 35, duration: 54, delay: -6, drift: 75, turn: 25, type: "oak", color: "#a1754e" },
  { x: 76, size: 23, duration: 63, delay: -42, drift: -65, turn: -21, type: "birch", color: "#9e9a6c" },
  { x: 87, size: 39, duration: 50, delay: -27, drift: 44, turn: 48, type: "maple", color: "#b37c53" },
  { x: 96, size: 28, duration: 57, delay: -49, drift: -80, turn: -46, type: "oak", color: "#b9a16b" },
  { x: 8, size: 20, duration: 65, delay: -51, drift: 55, turn: 32, type: "birch", color: "#a68e5e" },
  { x: 93, size: 22, duration: 60, delay: -16, drift: -52, turn: -63, type: "birch", color: "#a57d5c" },
] as const;

function Leaf({ type = "birch", className }: { type?: "oak" | "birch" | "maple"; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 64 80" fill="none" aria-hidden="true" focusable="false">
      {type === "oak" ? (
        <>
          <path d="M32 67C23 66 12 62 15 55C4 53 7 43 16 43C4 35 12 27 21 31C14 18 23 13 28 21C26 9 30 4 33 3C37 8 40 14 36 23C44 13 53 20 45 32C57 27 61 37 50 43C61 46 56 56 46 54C51 63 40 68 32 67Z" fill="currentColor" fillOpacity=".74" stroke="currentColor" strokeWidth=".8" />
          <path d="M32 77C35 58 32 36 33 11M33 52L21 46M33 39L42 32M33 59L42 56M33 29L27 24" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" />
        </>
      ) : type === "maple" ? (
        <>
          <path d="M32 65L14 62L17 54L5 43L16 40L12 26L25 32L25 18L31 23L36 5L42 25L49 19L46 36L59 32L54 45L61 49L44 58L44 65L32 65Z" fill="currentColor" fillOpacity=".72" stroke="currentColor" strokeWidth=".8" strokeLinejoin="round" />
          <path d="M27 77L36 17M31 58L18 45M33 45L24 35M31 58L48 47M34 40L43 31" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
        </>
      ) : (
        <>
          <path d="M31 66C8 55 10 30 36 6C58 31 55 58 31 66Z" fill="currentColor" fillOpacity=".68" stroke="currentColor" strokeWidth=".8" />
          <path d="M27 77L36 16M31 58L21 45M33 46L45 35M34 35L28 27" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

function useAutumnMotion() {
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const updatePreference = () => setReducedMotion(preference.matches);
    const updateVisibility = () => setHidden(document.hidden);
    updatePreference();
    updateVisibility();
    preference.addEventListener("change", updatePreference);
    document.addEventListener("visibilitychange", updateVisibility);
    return () => {
      preference.removeEventListener("change", updatePreference);
      document.removeEventListener("visibilitychange", updateVisibility);
    };
  }, []);

  return { paused, setPaused, reducedMotion, stopped: paused || reducedMotion || hidden };
}

export default function Turning26() {
  const { paused, setPaused, reducedMotion, stopped } = useAutumnMotion();

  return (
    <div className="t26-page">
      <a className="t26-skip" href="#notebook">Skip to notebook</a>

      <div className="t26-autumn" aria-hidden="true" data-paused={stopped}>
        {leaves.map((leaf, i) => (
          <span
            key={i}
            className="t26-leaf-fall"
            style={{
              left: `${leaf.x}%`,
              width: `${leaf.size}px`,
              color: leaf.color,
              "--fall-duration": `${leaf.duration}s`,
              "--fall-delay": `${leaf.delay}s`,
              "--drift": `${leaf.drift}px`,
              "--turn": `${leaf.turn}deg`,
              "--sway-duration": `${8 + (i % 5) * 1.3}s`,
            } as CSSProperties}
          >
            <span className="t26-leaf-sway"><Leaf type={leaf.type} /></span>
          </span>
        ))}
      </div>

      <div className="t26-frame">
        <header className="t26-header">
          <a href="https://www.haseebarshad.me" className="t26-home" aria-label="Haseeb Arshad, back to portfolio">
            <span className="t26-home-arrow" aria-hidden="true">↖</span>
            Haseeb Arshad
          </a>
          <a href="#notebook" className="t26-notebook-link">The notebook <span aria-hidden="true">↘</span></a>
        </header>

        <main id="main-content" className="t26-main">
          <section className="t26-intro" aria-labelledby="t26-title">
            <p className="t26-eyebrow"><span aria-hidden="true" /> A small corner of the internet</p>
            <div className="t26-title-wrap">
              <span className="t26-margin-note" aria-hidden="true">another year,<br />a little more life.</span>
              <h1 id="t26-title">Turning <em>26.</em></h1>
              <Leaf className="t26-title-leaf" type="oak" />
            </div>
            <p className="t26-description">Thoughts, observations, and a little room to grow.</p>
            <p className="t26-byline">A personal notebook by Haseeb Arshad</p>
            <a className="t26-scroll" href="#notebook" aria-label="Explore the notebook">
              <svg width="16" height="28" viewBox="0 0 16 28" fill="none" aria-hidden="true"><path d="M8 1V25M2 19L8 25L14 19" stroke="currentColor" strokeWidth="1" /></svg>
            </a>
          </section>

          <section className="t26-notebook" id="notebook" aria-labelledby="t26-notebook-title" tabIndex={-1}>
            <div className="t26-section-heading">
              <h2 id="t26-notebook-title">The notebook</h2>
              <span>{turning26Entries.length === 1 ? "The first entry" : `${turning26Entries.length} entries`}</span>
            </div>
            {turning26Entries.map((entry, index) => (
              <article className="t26-entry" key={entry.slug} aria-labelledby={entry.slug}>
                <div className="t26-entry-meta">
                  <span>Entry {String(index + 1).padStart(2, "0")}</span>
                  <time dateTime={entry.date}>{entry.dateLabel}</time>
                </div>
                <h3 id={entry.slug}>{entry.title}</h3>
                <div className="t26-entry-body">
                  {entry.paragraphs.map((paragraph, paragraphIndex) => <p key={paragraphIndex}>{paragraph}</p>)}
                </div>
              </article>
            ))}
            <p className="t26-notebook-caption">An open notebook. More to come.</p>
          </section>
        </main>

        <footer className="t26-footer">
          <span className="t26-footer-note"><Leaf /> One season at a time.</span>
          {reducedMotion ? (
            <span className="t26-motion-note">Leaves are still · reduced motion</span>
          ) : (
            <button
              type="button"
              className="t26-motion-toggle"
              aria-pressed={paused}
              onClick={() => setPaused((value) => !value)}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                {paused ? <path d="M3 1.5L10 6L3 10.5V1.5Z" fill="currentColor" /> : <path d="M4 2V10M8 2V10" stroke="currentColor" strokeWidth="1.5" />}
              </svg>
              {paused ? "Let the leaves fall" : "Pause the leaves"}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
