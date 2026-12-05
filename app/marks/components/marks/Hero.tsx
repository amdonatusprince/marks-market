// From Moi (MIT): https://github.com/ramakrishnanhulk20/Moi. Copy and data changed for Marks.
import { motion, useReducedMotion } from "framer-motion";
import { displayItalic } from "@/marks/lib/fonts";
import { AccountLink } from "@/marks/components/account-link";
import { AssetMark } from "@/marks/components/asset-mark";
import { useEffect, useState } from "react";
import type { CertificateProps } from "./Certificate";
import { Grain } from "./Grain";
import { HeroStage } from "./HeroStage";
import { SmoothScroll } from "./SmoothScroll";
import "./hero.css";

const EASE_OUT = [0.16, 1, 0.3, 1] as const;

type Word = { text: string; italic?: boolean };

const SLIDE_MS = 3000;

const SLIDES: readonly {
  id: string;
  lines: readonly (readonly Word[])[];
  description: string;
}[] = [
  {
    id: "trade",
    lines: [
      [{ text: "Trade" }, { text: "perps." }],
      [
        { text: "Defined", italic: true },
        { text: "risk.", italic: true },
      ],
    ],
    description:
      "Long or short the live mark, or open a fully collateralized option. One USDC balance.",
  },
  {
    id: "stocks",
    lines: [
      [{ text: "Buy" }, { text: "the" }, { text: "stock." }],
      [{ text: "Sell", italic: true }, { text: "it", italic: true }, { text: "anytime.", italic: true }],
    ],
    description:
      "Buy or sell at the posted price. The shares stay on your Marks balance.",
  },
  {
    id: "borrow",
    lines: [
      [{ text: "Borrow" }, { text: "against" }],
      [
        { text: "your", italic: true },
        { text: "positions.", italic: true },
      ],
    ],
    description:
      "Draw USDC against an open trade or a stock holding, and keep it. The fee is 1%.",
  },
  {
    id: "gift",
    lines: [
      [{ text: "Gift" }, { text: "your" }],
      [
        { text: "friends", italic: true },
        { text: "assets.", italic: true },
      ],
    ],
    description:
      "Gift anyone USDC, an open position, or shares. They claim it from the link. The fee is 1%.",
  },
];

export type TickerEntry = {
  name: string;
  price: string;
  logo?: string;
  color?: string;
};

function riseTransition(reduced: boolean, delay: number) {
  return reduced
    ? { opacity: { duration: 0.3 }, y: { duration: 0 } }
    : { duration: 0.9, delay, ease: EASE_OUT };
}

export function Hero({
  ticker,
  certificates,
}: {
  ticker: TickerEntry[];
  certificates?: CertificateProps[] | undefined;
}) {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      setIndex((current) => (current + 1) % SLIDES.length);
    }, SLIDE_MS);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <>
      <SmoothScroll />
      <section className="hero" aria-label="Marks">
        <HeroCopy index={index} />
        <LiveTicker entries={ticker} />
        <HeroStage certificates={certificates} slideIndex={index} />
        <Grain />
      </section>
    </>
  );
}

function HeroCopy({ index }: { index: number }) {
  const reduced = Boolean(useReducedMotion());

  return (
    <div className="hero-content">
      <div className="hero-inner">
        <div className="hero-slides" aria-live="off">
          {SLIDES.map((item, itemIndex) => {
            const active = itemIndex === index;
            const Heading = active ? "h1" : "p";
            return (
              <div
                className="hero-slide"
                key={item.id}
                data-active={active ? "true" : "false"}
                aria-hidden={active ? undefined : true}
              >
                <Heading className="hero-title">
                  {item.lines.map((line, lineIndex) => (
                    <span className="hero-title-line" key={lineIndex}>
                      {line.map((word, position) => (
                        <span key={word.text}>
                          {position > 0 ? " " : null}
                          <span
                            className={
                              word.italic
                                ? "hero-word hero-word-italic"
                                : "hero-word"
                            }
                            style={
                              word.italic
                                ? { fontFamily: displayItalic.style.fontFamily }
                                : undefined
                            }
                          >
                            {word.text}
                          </span>
                        </span>
                      ))}
                    </span>
                  ))}
                </Heading>
                <p className="hero-sub">{item.description}</p>
              </div>
            );
          })}
        </div>

        <motion.div
          className="hero-actions"
          initial={{ opacity: 0, y: 32 }}
          animate={{ opacity: 1, y: 0 }}
          transition={riseTransition(reduced, 0.6)}
        >
          <AccountLink className="hero-btn hero-btn-primary" href="/markets">
            Start trading
          </AccountLink>
          <AccountLink className="hero-btn hero-btn-secondary" href="/send">
            Send a gift
          </AccountLink>
        </motion.div>
      </div>
    </div>
  );
}

const COPIES = [0, 1, 2, 3];
/** Pixels per second for the price strip. A fixed duration races once every market is listed. */
const TICKER_SPEED = 48;

/** The price strip along the bottom of the hero. With no prices it renders nothing. */
function LiveTicker({ entries }: { entries: TickerEntry[] }) {
  const label = entries.map((entry) => `${entry.name}  ${entry.price}`).join("   ·   ");
  const seconds = tickerSeconds(label);
  return (
    <div
      className="hero-ticker"
      role="region"
      aria-label="Live prices"
      hidden={label === ""}
    >
      <div
        className="hero-ticker-track"
        style={{ animationDuration: `${seconds}s` }}
      >
        {COPIES.map((copy) => (
          <span
            className="hero-ticker-item"
            key={copy}
            aria-hidden={copy > 0 ? "true" : undefined}
          >
            {entries.map((entry, index) => (
              <span className="hero-ticker-quote" key={`${copy}-${index}`}>
                <AssetMark
                  asset={{
                    symbol: entry.name,
                    name: entry.name,
                    logo: entry.logo,
                    color: entry.color,
                  }}
                  size={18}
                />
                <span>
                  {entry.name} {entry.price}
                </span>
              </span>
            ))}
            <span className="hero-ticker-dot">·</span>
          </span>
        ))}
      </div>
    </div>
  );
}

function tickerSeconds(label: string) {
  // Four copies, and the loop travels half the track, so two copies pass per cycle.
  const distance = label.length * 7.8 * 2;
  return Math.max(40, Math.round(distance / TICKER_SPEED));
}
