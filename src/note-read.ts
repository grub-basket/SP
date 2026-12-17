import { parseYaml, type App, type TFile } from "obsidian";
import { frontmatterParts } from "./frontmatter-patch";

/** Frontmatter + body of a note, read from the FILE: the metadata cache lags a
 *  note made or changed a moment ago. Null = it can't be read. */
export async function readNote(app: App, f: TFile): Promise<{ fm: Record<string, unknown>; body: string } | null> {
  try {
    const text = await app.vault.read(f);
    const parts = frontmatterParts(text);
    if (!parts) return { fm: {}, body: text };
    let fm: Record<string, unknown> = {};
    try { fm = (parseYaml(parts.yamlText) as Record<string, unknown>) ?? {}; } catch { fm = {}; }
    return { fm, body: parts.body };
  } catch { return null; }
}
