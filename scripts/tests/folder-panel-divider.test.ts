// 0.653.64 (review (r) r6 M1): the folders panel's divider listener lives on the
// divider, so a redraw doesn't leave the view holding every old divider.
(globalThis as any).window ??= globalThis;
import { StashpadFolderPanelView } from "../../src/folder-panel-view";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
class El {
  children: El[] = []; style: Record<string, string> = {}; cls: string; removed = false; listeners = 0;
  constructor(cls = "") { this.cls = cls; }
  createDiv(o?: { cls?: string }): El { const e = new El(o?.cls); this.children.push(e); return e; }
  createSpan(o?: { cls?: string }): El { return this.createDiv(o); }
  createEl(_t: string, o?: { cls?: string }): El { return this.createDiv(o); }
  empty(): void { for (const c of this.children) c.removed = true; this.children = []; }
  addClass(): void {} setAttr(): void {} setCssStyles(): void {}
  addEventListener(): void { this.listeners++; }
  querySelectorAll(): El[] { return []; }
}
const v: any = Object.create(StashpadFolderPanelView.prototype);
const registered: El[] = [];
const root = new El("root");
Object.assign(v, {
  contentEl: root,
  plugin: { settings: { folderPanelPinnedFraction: 0.5 }, encryption: null },
  installGestureListeners() {}, renderPinned() {}, renderFolders() {},
  registerDomEvent(el: El) { registered.push(el); },
});
for (let i = 0; i < 50; i++) v.renderBody();
const all: El[] = []; const walk = (e: El): void => { all.push(e); e.children.forEach(walk); }; walk(root);
__eq(registered.length, 0, "the view holds no divider registrations after 50 redraws");
__eq(all.filter((e) => e.listeners > 0).length, 1, "the divider on screen has its drag listener");
