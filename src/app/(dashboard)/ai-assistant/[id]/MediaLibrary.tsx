"use client";

import { useRef, useState, useTransition } from "react";
import { Film, ImagePlus, Link2, Loader2, Plus, Trash2, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { plainStorageError, storageFaultFor } from "@/lib/data-error";
import { importDriveMedia, saveAssistantMedia } from "@/app/(dashboard)/portal-actions";
import {
  MAX_FILES,
  MAX_SETS,
  driveFileId,
  fileProblem,
  kindFromLink,
  readMediaLibrary,
  type MediaFile,
} from "@/lib/assistant-media";
import { SectionCard } from "./EditorControls";

interface DraftSet {
  key: string;
  title: string;
  note: string;
  caption: string;
  files: MediaFile[];
}

const fieldClass =
  "w-full bg-white/5 border border-white/12 rounded-xl px-4 py-2.5 text-sm text-white placeholder-white/30 focus:outline-none focus:border-accent/50 transition-all";

/**
 * "Send them the showroom video." The assistant's own photos and videos,
 * in named sets, uploaded from the gallery or brought in from a Google
 * Drive link — no product needed.
 */
export default function MediaLibrary({
  assistantId,
  orgId,
  saved,
}: {
  assistantId: string;
  orgId: string;
  saved: unknown;
}) {
  const [sets, setSets] = useState<DraftSet[]>(() =>
    readMediaLibrary(saved).map((set) => ({ ...set, key: set.id }))
  );
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const update = (key: string, change: Partial<DraftSet>) =>
    setSets((current) => current.map((set) => (set.key === key ? { ...set, ...change } : set)));

  const addSet = () =>
    setSets((current) => [
      ...current,
      { key: crypto.randomUUID(), title: "", note: "", caption: "", files: [] },
    ]);

  const save = () =>
    startTransition(async () => {
      const outcome = await saveAssistantMedia(
        assistantId,
        sets
          .filter((set) => set.title.trim() || set.files.length > 0)
          .map(({ key, ...set }) => ({ id: key, ...set }))
      );
      setResult({
        ok: outcome.ok,
        text: outcome.ok ? (outcome.message ?? "Saved.") : (outcome.error ?? "Could not save."),
      });
    });

  return (
    <div id="photos-videos" className="scroll-mt-24">
      <SectionCard
        title="Photos & videos"
        icon={<Film className="w-4 h-4" />}
        description="Things the assistant can send in the chat when a customer asks: a showroom tour, a price list, a demo video. Upload from your gallery or paste a Google Drive link."
      >
        <div className="space-y-4">
          {sets.length === 0 && (
            <p className="text-[13px] text-white/50 leading-relaxed">
              Nothing yet. Add a set, give it a name like “Showroom video” and a line saying when to
              send it, then add the files.
            </p>
          )}

          {sets.map((set) => (
            <SetEditor
              key={set.key}
              set={set}
              orgId={orgId}
              onChange={(change) => update(set.key, change)}
              onRemove={() => setSets((current) => current.filter((row) => row.key !== set.key))}
            />
          ))}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            {sets.length < MAX_SETS && (
              <button
                type="button"
                onClick={addSet}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-white/15 text-sm font-semibold text-white/75 hover:text-white hover:border-white/30 transition-colors"
              >
                <Plus className="w-4 h-4" />
                Add a set
              </button>
            )}
            <button
              type="button"
              onClick={save}
              disabled={pending}
              className="btn-primary text-sm ml-auto disabled:opacity-60"
            >
              {pending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Save photos & videos
            </button>
          </div>
          {result && (
            <p
              role="status"
              className={`text-[13px] leading-relaxed ${result.ok ? "text-accent-ink" : "text-[#F87171]"}`}
            >
              {result.text}
            </p>
          )}
        </div>
      </SectionCard>
    </div>
  );
}

function SetEditor({
  set,
  orgId,
  onChange,
  onRemove,
}: {
  set: DraftSet;
  orgId: string;
  onChange: (change: Partial<DraftSet>) => void;
  onRemove: () => void;
}) {
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);
  const room = MAX_FILES - set.files.length;

  const addFiles = (files: MediaFile[]) =>
    onChange({ files: [...set.files, ...files].slice(0, MAX_FILES) });

  const upload = async (list: FileList) => {
    setProblem(null);
    if (room <= 0) {
      setProblem(`Up to ${MAX_FILES} files per set.`);
      return;
    }
    const chosen = Array.from(list).slice(0, room);
    for (const file of chosen) {
      const reason = fileProblem(file.name, file.type, file.size);
      if (reason) {
        setProblem(reason);
        return;
      }
    }

    setBusy(true);
    const supabase = createClient();
    const added: MediaFile[] = [];
    try {
      for (const file of chosen) {
        const safe = file.name.replace(/[^\w.-]+/g, "-").slice(-60);
        const path = `${orgId}/assistant-media/${crypto.randomUUID()}-${safe}`;
        const { error } = await supabase.storage
          .from("media")
          .upload(path, file, { contentType: file.type, upsert: false });
        if (error) {
          setProblem(plainStorageError(storageFaultFor(error.message)));
          break;
        }
        added.push({
          url: supabase.storage.from("media").getPublicUrl(path).data.publicUrl,
          kind: file.type.startsWith("video/") ? "video" : "image",
        });
      }
    } finally {
      if (added.length > 0) addFiles(added);
      setBusy(false);
      if (picker.current) picker.current.value = "";
    }
  };

  const addLink = async () => {
    const url = link.trim();
    if (!url) return;
    setProblem(null);
    if (room <= 0) {
      setProblem(`Up to ${MAX_FILES} files per set.`);
      return;
    }
    if (driveFileId(url)) {
      setBusy(true);
      const outcome = await importDriveMedia(url);
      setBusy(false);
      if (!outcome.ok || !outcome.file) {
        setProblem(outcome.error ?? "Could not bring that file in from Drive.");
        return;
      }
      addFiles([outcome.file]);
    } else if (/^https:\/\/\S+$/i.test(url)) {
      addFiles([{ url, kind: kindFromLink(url) }]);
    } else {
      setProblem("Paste a Google Drive link, or a link that starts with https://");
      return;
    }
    setLink("");
  };

  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
      <div className="flex items-start gap-2">
        <div className="grid sm:grid-cols-2 gap-3 flex-1 min-w-0">
          <label className="block">
            <span className="block text-xs font-medium text-white/70 mb-1.5">Name</span>
            <input
              value={set.title}
              onChange={(event) => onChange({ title: event.target.value })}
              placeholder="Showroom video"
              maxLength={80}
              className={fieldClass}
            />
          </label>
          <label className="block">
            <span className="block text-xs font-medium text-white/70 mb-1.5">When to send it</span>
            <input
              value={set.note}
              onChange={(event) => onChange({ note: event.target.value })}
              placeholder="When they ask where we are or want to see the showroom"
              maxLength={300}
              className={fieldClass}
            />
          </label>
        </div>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${set.title || "this set"}`}
          className="mt-6 w-9 h-9 shrink-0 rounded-full grid place-items-center border border-white/12 text-white/45 hover:text-[#F87171] hover:border-[#F87171]/40 transition-colors"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>

      <label className="block">
        <span className="block text-xs font-medium text-white/70 mb-1.5">
          Message under the first file <span className="text-white/35">(optional)</span>
        </span>
        <input
          value={set.caption}
          onChange={(event) => onChange({ caption: event.target.value })}
          placeholder="Open Mon–Sat, 10am to 8pm 📍"
          maxLength={1024}
          className={fieldClass}
        />
      </label>

      {set.files.length > 0 && (
        <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
          {set.files.map((file, index) => (
            <div
              key={`${file.url}-${index}`}
              className="relative aspect-square rounded-xl overflow-hidden border border-white/10 bg-black/20"
            >
              {file.kind === "video" ? (
                <video src={file.url} muted preload="metadata" className="w-full h-full object-cover" />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element -- user uploads on any host
                <img src={file.url} alt="" className="w-full h-full object-cover" />
              )}
              {file.kind === "video" && (
                <span className="absolute left-1.5 bottom-1.5 rounded-full bg-black/60 px-2 py-0.5 text-[10.5px] font-semibold text-white">
                  Video
                </span>
              )}
              <button
                type="button"
                onClick={() => onChange({ files: set.files.filter((_, at) => at !== index) })}
                aria-label="Remove this file"
                className="absolute right-1 top-1 w-6 h-6 rounded-full grid place-items-center bg-black/60 text-white hover:bg-[#F87171]"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {room > 0 && (
        <div className="flex flex-col sm:flex-row gap-2">
          <button
            type="button"
            onClick={() => picker.current?.click()}
            disabled={busy}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-accent/12 border border-accent/30 text-sm font-semibold text-accent-ink hover:bg-accent/20 transition-colors disabled:opacity-60"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImagePlus className="w-4 h-4" />}
            From gallery
          </button>
          <input
            ref={picker}
            type="file"
            accept="image/jpeg,image/png,video/mp4,video/3gpp"
            multiple
            hidden
            onChange={(event) => event.target.files && upload(event.target.files)}
          />
          <div className="flex gap-2 flex-1 min-w-0">
            <div className="relative flex-1 min-w-0">
              <Link2 className="w-3.5 h-3.5 text-white/35 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={link}
                onChange={(event) => setLink(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addLink();
                  }
                }}
                placeholder="Paste a Google Drive link"
                className={`${fieldClass} pl-9`}
              />
            </div>
            <button
              type="button"
              onClick={addLink}
              disabled={busy || !link.trim()}
              className="px-4 py-2.5 rounded-xl border border-white/15 text-sm font-semibold text-white/75 hover:text-white hover:border-white/30 transition-colors disabled:opacity-50"
            >
              Add
            </button>
          </div>
        </div>
      )}
      <p className="text-[12px] text-white/35 leading-relaxed">
        JPG or PNG photos up to 5 MB, MP4 videos up to 16 MB — WhatsApp&apos;s limits. Drive files
        must be shared as “Anyone with the link”.
      </p>
      {problem && <p className="text-[12.5px] text-[#F87171] leading-relaxed">{problem}</p>}
    </div>
  );
}
