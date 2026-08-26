"use client";
import { useState, useRef, useEffect } from "react";

interface Option {
  value: string;
  label: string;
}

interface Props {
  value: string;
  onChange: (v: string) => void;
  options: Option[];
  placeholder?: string;
  style?: React.CSSProperties;
}

export default function CustomSelect({ value, onChange, options, placeholder = "— escolha —", style }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const selected = options.find(o => o.value === value);

  useEffect(() => {
    function handler(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  return (
    <div ref={ref} style={{ position: "relative", width: "100%", ...style }}>
      {/* Trigger */}
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          background: "var(--ink)",
          color: selected ? "var(--text)" : "var(--faint)",
          border: `1px solid ${open ? "var(--accent)" : "var(--line2)"}`,
          borderRadius: 8,
          padding: "9px 11px",
          fontFamily: "var(--sans)",
          fontSize: 14,
          cursor: "pointer",
          transition: "border-color .15s, box-shadow .15s",
          boxShadow: open ? "0 0 0 3px var(--accent-soft)" : "none",
          outline: "none",
          textAlign: "left",
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {selected ? selected.label : placeholder}
        </span>
        <svg
          width="14" height="14" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"
          style={{
            flexShrink: 0,
            marginLeft: 8,
            color: "var(--faint)",
            transition: "transform .2s",
            transform: open ? "rotate(180deg)" : "rotate(0deg)",
          }}
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {/* Dropdown */}
      {open && (
        <div style={{
          position: "absolute",
          top: "calc(100% + 4px)",
          left: 0,
          right: 0,
          zIndex: 999,
          background: "#141414",
          border: "1px solid var(--line2)",
          borderRadius: 10,
          overflow: "hidden",
          boxShadow: "0 8px 32px rgba(0,0,0,.6)",
          animation: "fadeUp .12s ease both",
        }}>
          {options.map(o => (
            <button
              key={o.value}
              type="button"
              onClick={() => { onChange(o.value); setOpen(false); }}
              style={{
                width: "100%",
                display: "block",
                textAlign: "left",
                padding: "9px 12px",
                background: o.value === value ? "var(--accent-soft)" : "transparent",
                color: o.value === value ? "var(--accent)" : "var(--text)",
                border: "none",
                borderBottom: "1px solid rgba(34,197,94,.05)",
                fontFamily: "var(--sans)",
                fontSize: 14,
                cursor: "pointer",
                transition: "background .12s, color .12s",
              }}
              onMouseEnter={e => {
                if (o.value !== value) {
                  (e.target as HTMLElement).style.background = "rgba(34,197,94,.07)";
                  (e.target as HTMLElement).style.color = "var(--text)";
                }
              }}
              onMouseLeave={e => {
                if (o.value !== value) {
                  (e.target as HTMLElement).style.background = "transparent";
                  (e.target as HTMLElement).style.color = "var(--text)";
                }
              }}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
