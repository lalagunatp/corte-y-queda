import { useEffect, useRef, useState } from "react";
import { CAPTION_MODELS, DEFAULT_CAPTION_MODEL, captionModelReady, generateCaptions } from "../ai/captions";
import { saveFile } from "../platform";
import { DEFAULT_SUBTITLE_STYLE, subtitleClips, subtitleStyleOf, useEditor } from "../store";
import { formatEditable, parseEditable, parseSubtitles, toSrt } from "../subtitles";
import type { MediaClip, TextClip } from "../types";
import { COMPACT_QUERY, useUi } from "../ui";
import { clipEnd } from "../util";
import { Icon } from "./Icon";
import { Segmented, Slider } from "./controls";
import { TextStyleEditor } from "./TextStyleEditor";
import { TranslateSubtitles } from "./TranslateSubtitles";
import { engineRef } from "./Preview";

/** Idioma para Whisper, nombre y código de dos letras que se guarda en la pista. */
const LANGUAGES: [string, string, string?][] = [
  ["spanish", "Español", "es"],
  ["english", "Inglés", "en"],
  ["portuguese", "Portugués", "pt"],
  ["french", "Francés", "fr"],
  ["german", "Alemán", "de"],
  ["italian", "Italiano", "it"],
  ["", "Detectar automáticamente"],
];

const MIN_LINE = 0.2;

/** Campo de tiempo editable (mm:ss.d) que solo confirma valores válidos al salir del campo. */
function TimeField({ value, label, onCommit }: { value: number; label: string; onCommit(v: number): boolean }) {
  const [draft, setDraft] = useState(formatEditable(value));
  const [bad, setBad] = useState(false);
  useEffect(() => setDraft(formatEditable(value)), [value]);
  const commit = () => {
    const v = parseEditable(draft);
    const ok = v != null && onCommit(v);
    setBad(!ok);
    if (!ok) setDraft(formatEditable(value));
  };
  return (
    <input
      className={`time ${bad ? "bad" : ""}`}
      value={draft}
      inputMode="decimal"
      aria-label={label}
      title={`${label} (mm:ss.d)`}
      onChange={(e) => {
        setDraft(e.target.value);
        setBad(false);
      }}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
    />
  );
}

function Generate({ onDone }: { onDone(n: number): void }) {
  const clips = useEditor((s) => s.project.clips);
  const assets = useEditor((s) => s.project.assets);
  const preferred = useUi((s) => s.subtitleSource);
  const kinds = new Map(assets.map((a) => [a.id, a]));
  const sources = clips.filter((c): c is MediaClip => c.type === "media" && kinds.get(c.assetId)?.kind !== "image").sort((a, b) => a.start - b.start);
  const [source, setSource] = useState<string>(preferred && sources.some((c) => c.id === preferred) ? preferred : (sources[0]?.id ?? ""));
  const [language, setLanguage] = useState("spanish");
  const [model, setModel] = useState(DEFAULT_CAPTION_MODEL);
  const [busy, setBusy] = useState<{ stage: string; fraction: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [playAlong, setPlayAlong] = useState(true);
  const project = useEditor((s) => s.project);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (preferred && sources.some((c) => c.id === preferred)) setSource(preferred);
    // Solo reacciona a una nueva petición desde el inspector.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preferred]);

  const clip = sources.find((c) => c.id === source);

  const run = async () => {
    if (!clip) return;
    const s = useEditor.getState;
    setError(null);
    setBusy({ stage: "Preparando audio", fraction: null });
    abort.current = new AbortController();
    engineRef.current?.resumeAudio();

    // Volver a generar sobre el mismo video sustituye los subtítulos que ya cubren ese tramo.
    const clipEndT = clip.start + clip.duration;
    const overlapping = subtitleClips(s().project).filter((l) => l.start < clipEndT && clipEnd(l) > clip.start);
    const replace = overlapping.length > 0 && confirm(`Este video ya tiene ${overlapping.length} subtítulos. ¿Reemplazarlos por los nuevos?`);

    // Todo el resultado cuenta como un solo paso para Deshacer.
    s().beginGesture();
    if (replace) {
      const gone = new Set(overlapping.map((l) => l.id));
      s().edit((p) => ({ clips: p.clips.filter((c) => !gone.has(c.id)) }));
    }

    const created = new Set<string>();
    let processedUntil = clip.start;
    let finished = false;
    let waiting = false;
    let started = false;
    // Reproducción en directo: si el cabezal alcanza la parte aún sin procesar, se espera.
    const follow = window.setInterval(() => {
      if (!playAlong || !started) return;
      const st = s();
      if (!finished && st.playing && st.time > processedUntil - 0.2) {
        st.setPlaying(false);
        waiting = true;
      } else if (waiting && (finished || processedUntil > st.time + 2)) {
        st.setPlaying(true);
        waiting = false;
      }
    }, 120);

    try {
      const n = await generateCaptions(clip, {
        language: language || null,
        model,
        maxChars: project.width < project.height ? 32 : 42,
        signal: abort.current.signal,
        onProgress: (stage, fraction) => setBusy({ stage: waiting ? "Esperando la siguiente parte…" : stage, fraction }),
        onLines: (lines, until) => {
          for (const id of s().addSubtitles(lines, { lang: LANGUAGES.find(([v]) => v === language)?.[2] })) created.add(id);
          processedUntil = until;
          if (playAlong && !started && lines.length) {
            started = true;
            s().select([]);
            s().setTime(Math.max(clip.start, lines[0].start - 0.4));
            s().setPlaying(true);
          }
        },
        onReset: () => {
          s().edit((p) => ({ clips: p.clips.filter((c) => !created.has(c.id)) }));
          created.clear();
          processedUntil = clip.start;
        },
      });
      finished = true;
      if (!n) setError("No se detectó voz en este clip.");
      else onDone(n);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setError(e instanceof Error ? e.message : String(e));
    } finally {
      finished = true;
      window.clearInterval(follow);
      if (waiting) s().setPlaying(false);
      s().endGesture();
      setBusy(null);
      abort.current = null;
    }
  };

  if (!sources.length) {
    return (
      <div className="gen">
        <p className="lead">Primero añade a la línea de tiempo el video (o audio) donde se habla.</p>
      </div>
    );
  }

  const quality = CAPTION_MODELS.find((m) => m.id === model) ?? CAPTION_MODELS[1];
  const firstTime = !captionModelReady(model);
  const estimate = clip ? estimateMinutes(clip.duration * quality.speed) : "";

  return (
    <div className="gen">
      <p className="lead">La app escucha el audio y escribe sola lo que se dice, con sus tiempos.</p>

      <label className="step">
        <span className="num">1</span>
        <span className="step-body">
          <b>¿De qué video?</b>
          <select value={source} onChange={(e) => setSource(e.target.value)} disabled={!!busy}>
            {sources.map((c) => (
              <option key={c.id} value={c.id}>
                {kinds.get(c.assetId)?.name} · empieza en {formatEditable(c.start)}
              </option>
            ))}
          </select>
        </span>
      </label>

      <label className="step">
        <span className="num">2</span>
        <span className="step-body">
          <b>¿En qué idioma hablan?</b>
          <select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={!!busy}>
            {LANGUAGES.map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </select>
        </span>
      </label>

      <div className="step">
        <span className="num">3</span>
        <span className="step-body">
          <b>Calidad</b>
          <div className="segmented">
            {CAPTION_MODELS.map((m) => (
              <button key={m.id} className={model === m.id ? "on" : ""} onClick={() => setModel(m.id)} disabled={!!busy}>
                <b>{m.name}</b>
                <small>{m.hint}</small>
              </button>
            ))}
          </div>
        </span>
      </div>

      {busy ? (
        <>
          <div className={`progress slim ${busy.fraction == null ? "indeterminate" : ""}`} role="progressbar" aria-valuenow={busy.fraction == null ? undefined : Math.round(busy.fraction * 100)}>
            <div style={{ width: busy.fraction == null ? undefined : `${Math.max(3, busy.fraction * 100)}%` }} />
            <span>{busy.stage}</span>
          </div>
          <button className="wide" onClick={() => abort.current?.abort()}>
            Cancelar
          </button>
        </>
      ) : (
        <button className="primary wide big" onClick={run} disabled={!clip}>
          <Icon name="sparkles" /> Crear subtítulos
        </button>
      )}

      <button className={`toggle ${playAlong ? "on" : ""}`} role="switch" aria-checked={playAlong} onClick={() => setPlayAlong(!playAlong)}>
        <span>Reproducir mientras se crean</span>
        <span className="knob" />
      </button>

      {error && <p className="error">{error}</p>}

      <ul className="facts">
        <li>
          {playAlong
            ? "El video se reproduce y los subtítulos aparecen a medida que se crean; si la reproducción los alcanza, espera un momento."
            : `Tardará ${estimate}.`}{" "}
          Deja este panel abierto mientras trabaja.
        </li>
        {firstTime && <li>La primera vez se descarga el reconocimiento de voz ({quality.downloadMB} MB). Solo ocurre una vez.</li>}
        <li>Tu audio no se sube a internet: todo se hace en este equipo.</li>
      </ul>
    </div>
  );
}

/** Rango aproximado: lo medido con aceleración gráfica hasta el triple en equipos sin ella. */
function estimateMinutes(seconds: number): string {
  const low = Math.max(1, Math.round(seconds / 60));
  const high = Math.max(low + 1, Math.round((seconds * 3) / 60));
  return seconds < 45 ? "menos de 1 minuto" : `entre ${low} y ${high} minutos`;
}

function Style({ lines }: { lines: TextClip[] }) {
  const updateClips = useEditor((s) => s.updateClips);
  const style = lines[0] ? subtitleStyleOf(lines[0]) : DEFAULT_SUBTITLE_STYLE;
  const ids = lines.map((l) => l.id);
  const apply = (patch: Partial<TextClip>) => updateClips(ids, patch);
  return (
    <div className="gen">
      <section className="group">
        <h4>Tamaño</h4>
        <Segmented
          value={style.fontSize}
          onPick={(fontSize) => apply({ fontSize })}
          options={[
            { value: 40, label: "Chico" },
            { value: 56, label: "Mediano" },
            { value: 76, label: "Grande" },
            { value: 100, label: "Enorme" },
          ]}
        />
      </section>
      <section className="group">
        <h4>Posición</h4>
        <Segmented
          value={style.y}
          onPick={(y) => apply({ y, x: 0 })}
          options={[
            { value: -0.72, label: "Arriba" },
            { value: 0, label: "Centro" },
            { value: 0.72, label: "Abajo" },
          ]}
        />
      </section>
      <TextStyleEditor value={style} onChange={apply} sample="Hola" />
      <details className="group">
        <summary>Avanzado</summary>
        <Slider label="Tamaño" value={style.fontSize} min={16} max={200} step={1} unit="px" onChange={(fontSize) => apply({ fontSize })} />
        <Slider label="Altura" value={style.y} min={-1} max={1} step={0.01} onChange={(y) => apply({ y, x: 0 })} />
      </details>
    </div>
  );
}

export function Subtitles() {
  const project = useEditor((s) => s.project);
  const time = useEditor((s) => s.time);
  const selected = useEditor((s) => s.selected);
  const lines = subtitleClips(project);
  const s = useEditor.getState;
  const [focusId, setFocusId] = useState<string | null>(null);
  const [open, setOpen] = useState<"generate" | "style" | "translate" | null>(lines.length ? null : "generate");
  const [review, setReview] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const activeId = lines.find((l) => time >= l.start && time < clipEnd(l))?.id;

  // Mantiene visible la línea que se está reproduciendo.
  useEffect(() => {
    if (!activeId || !s().playing) return;
    list.current?.querySelector(`[data-id="${activeId}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeId, s]);

  // Un subtítulo tocado en el video o en la línea de tiempo se muestra y se resalta aquí.
  const focus = useUi((u) => u.focusSubtitle);
  const [flash, setFlash] = useState<string | null>(null);
  useEffect(() => {
    if (!focus) return;
    const row = list.current?.querySelector<HTMLElement>(`[data-id="${focus.id}"]`);
    if (!row) return;
    row.scrollIntoView({ block: "center", behavior: "smooth" });
    setFlash(focus.id);
    // En el celular no se enfoca para no abrir el teclado encima del video.
    if (!window.matchMedia(COMPACT_QUERY).matches) row.querySelector("textarea")?.focus({ preventScroll: true });
    const t = setTimeout(() => setFlash(null), 1200);
    return () => clearTimeout(t);
  }, [focus]);

  const add = () => {
    const t = s().time;
    const covering = lines.find((l) => t >= l.start && t < clipEnd(l));
    const start = covering ? clipEnd(covering) : t;
    const next = lines.find((l) => l.start > start + 0.05);
    const end = next && next.start - start >= 0.5 ? Math.min(start + 2, next.start) : start + 2;
    const [id] = s().addSubtitles([{ start, end, text: "" }]);
    s().select([id]);
    setFocusId(id);
  };

  const setTiming = (l: TextClip, start: number, end: number): boolean => {
    if (!(start >= 0) || !(end - start >= MIN_LINE)) return false;
    s().updateClip(l.id, { start, duration: end - start });
    return true;
  };

  const seek = (l: TextClip) => {
    s().setPlaying(false);
    s().setTime(l.start);
    s().select([l.id]);
  };

  const exportSrt = async () => {
    const srt = toSrt(lines.map((l) => ({ start: l.start, end: clipEnd(l), text: l.text })));
    const name = `${project.name.replace(/[\\/:*?"<>|]+/g, "_") || "subtitulos"}.srt`;
    try {
      await saveFile(new Blob([srt], { type: "application/x-subrip" }), name, { description: "Subtítulos SRT", mime: "application/x-subrip", extension: ".srt" });
      s().setStatus(`Exportado ${name}`);
    } catch {
      // Cancelado por el usuario.
    }
  };

  const importFile = async (file: File) => {
    const { lines: parsed, skipped } = parseSubtitles(await file.text());
    if (!parsed.length) {
      s().setStatus("El archivo no contiene subtítulos válidos");
      return;
    }
    if (lines.length && !confirm(`¿Reemplazar los ${lines.length} subtítulos actuales por los ${parsed.length} del archivo?`)) return;
    s().addSubtitles(parsed, { replace: true });
    s().setStatus(`${parsed.length} subtítulos importados${skipped ? ` · ${skipped} bloque(s) ignorado(s)` : ""}`);
  };

  return (
    <div className="subs">
      <button className={`auto-toggle wide big ${open === "generate" ? "on" : "primary"}`} onClick={() => setOpen(open === "generate" ? null : "generate")}>
        <Icon name="sparkles" /> {open === "generate" ? "Ocultar creación automática" : "Crear automáticamente"}
      </button>
      <div className="subs-actions">
        <button className="sa-add" onClick={add} title="Escribir tú un subtítulo donde está la línea verde">
          <Icon name="plus" /> Añadir a mano
        </button>
        <button className={`sa-style ${open === "style" ? "on" : ""}`} onClick={() => setOpen(open === "style" ? null : "style")} disabled={!lines.length} title="Cambiar la letra, el color y el tamaño de todos los subtítulos">
          <Icon name="type" /> Estilo
        </button>
        <button className={`sa-translate ${open === "translate" ? "on" : ""}`} onClick={() => setOpen(open === "translate" ? null : "translate")} disabled={!lines.length} title="Pasar todos los subtítulos a otro idioma">
          <Icon name="captions" /> Traducir
        </button>
        <details className="menu">
          <summary className="tool" aria-label="Archivo de subtítulos" title="Abrir o guardar un archivo de subtítulos (.srt)">
            <Icon name="more" />
          </summary>
          <div className="menu-pop down">
            <button onClick={() => fileInput.current?.click()}>
              <Icon name="upload" /> Abrir archivo de subtítulos (.srt / .vtt)
            </button>
            <button onClick={() => void exportSrt()} disabled={!lines.length}>
              <Icon name="download" /> Guardar como archivo .srt
            </button>
          </div>
        </details>
        <input
          ref={fileInput}
          type="file"
          hidden
          accept=".srt,.vtt,text/vtt,application/x-subrip"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void importFile(f);
          }}
        />
      </div>

      {open === "generate" && (
        <Generate
          onDone={(n) => {
            setOpen(null);
            setReview(n);
            s().setStatus(`${n} subtítulos creados`);
          }}
        />
      )}
      {open === "style" && <Style lines={lines} />}
      {open === "translate" && (
        <TranslateSubtitles
          lines={lines}
          onDone={(message) => {
            setOpen(null);
            setNotice(message);
          }}
        />
      )}
      {notice && (
        <div className="notice">
          <Icon name="check" />
          <p>{notice}</p>
          <button className="ghost square" onClick={() => setNotice(null)} aria-label="Cerrar aviso">
            <Icon name="close" size={14} />
          </button>
        </div>
      )}

      {review != null && lines.length > 0 && (
        <div className="notice">
          <Icon name="check" />
          <p>
            <b>¡Listo! {review} frases.</b> Revísalas: toca el número de una frase para escucharla y corrige el texto si algo no se entendió bien.
          </p>
          <button className="ghost square" onClick={() => setReview(null)} aria-label="Cerrar aviso">
            <Icon name="close" size={14} />
          </button>
        </div>
      )}

      {lines.length === 0 ? (
        <p className="lead subs-empty">
          Aún no hay subtítulos. Usa <b>Crear automáticamente</b> para sacarlos de la voz del video, o <b>Añadir a mano</b> para escribir uno donde está la línea verde.
        </p>
      ) : (
        <div className="subs-list" ref={list}>
          {lines.map((l, i) => (
            <div
              key={l.id}
              data-id={l.id}
              className={`sub-row ${l.id === activeId ? "active" : ""} ${selected.includes(l.id) ? "selected" : ""} ${flash === l.id ? "flash" : ""}`}
            >
              <div className="sub-head">
                <button className="sub-index" onClick={() => seek(l)} title="Ir a este subtítulo y escucharlo">
                  {i + 1}
                </button>
                <TimeField value={l.start} label="Inicio" onCommit={(v) => setTiming(l, v, clipEnd(l))} />
                <button className="ghost mini" onClick={() => setTiming(l, s().time, clipEnd(l))} title="Que empiece donde está la línea verde" aria-label="Empezar en la línea verde">
                  <Icon name="start" size={12} />
                </button>
                <span className="muted">→</span>
                <TimeField value={clipEnd(l)} label="Fin" onCommit={(v) => setTiming(l, l.start, v)} />
                <button className="ghost mini" onClick={() => setTiming(l, l.start, s().time)} title="Que termine donde está la línea verde" aria-label="Terminar en la línea verde">
                  <Icon name="end" size={12} />
                </button>
                <span className="grow" />
                <button
                  className="ghost mini"
                  onClick={() => {
                    s().select([l.id]);
                    s().deleteSelected();
                  }}
                  title="Borrar este subtítulo"
                  aria-label="Borrar subtítulo"
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
              <textarea
                rows={1}
                value={l.text}
                placeholder="Escribe el subtítulo…"
                autoFocus={l.id === focusId}
                onFocus={() => {
                  s().select([l.id]);
                  if (!s().playing) s().setTime(l.start);
                }}
                onChange={(e) => s().updateClip(l.id, { text: e.target.value })}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
