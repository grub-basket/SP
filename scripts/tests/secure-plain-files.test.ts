/* 0.672.2: what is said about plain files found in a secure folder. */
import { plainFilesMessage, plainMark, topMost } from "../../src/secure-plain-files";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
const it = (path: string, name: string | null = path.split("/").pop()!) => ({ path, name });
const live = { added: true, converted: false, next: "unlock" }, old = { added: false, converted: false, next: "unlock" };
const first = (m: string): string => m.split(/ (?=Stashpad encrypts|Encrypt )/)[0];

__eq(topMost([it("S/Trip/a.md"), it("S/Trip"), it("S/Trip/in/b.md"), it("S/Trip 2.md")]).map((i) => i.path), ["S/Trip", "S/Trip 2.md"], "a dropped folder stands for what's in it");
__eq(first(plainFilesMessage("S", [it("S/a.md")], live)), "“a.md” was added to the secure folder **S** as a plain, unencrypted file.", "one");
__eq(first(plainFilesMessage("S", ["a", "b", "c", "d", "e"].map((n) => it(`S/${n}`)), live)), "“a”, “b”, “c” and 2 more were added to the secure folder **S** as plain, unencrypted files.", "a batch names three and counts the rest");
__eq(first(plainFilesMessage("S", [it("S/a"), it("S/b", null)], old)), "“a” and 1 more in the secure folder **S** aren't encrypted.", "a covered one is only counted");
const conv = plainFilesMessage("S", [it("S/Secret one.md", null), it("S/Secret two.md", null)], { added: true, converted: true, next: "ask" });
__eq([plainFilesMessage("S", [it("S/a")], live).split("file. ")[1], conv.split("files. ")[1] ?? conv.split("). ")[1]], ["Stashpad encrypts it once the folder is unlocked.", "Encrypt them, or move them to another folder."], "what happens next");
__eq([conv.startsWith("2 files were added"), conv.includes("Secret")], [true, false], "converted folder: no names");
__eq(plainFilesMessage("S", [it("S/a", null)], old).startsWith("A file in the secure folder **S** isn't encrypted."), true, "one, unnamed");
__eq([plainMark([it("S/a"), it("S/b")]) === plainMark([it("S/b"), it("S/a")]), plainMark([it("S/a")]) === plainMark([it("S/b")]), plainMark([it("S/Secret")]).includes("Secret")], [true, false, false], "the mark: any order, other files differ, no names");
