// Types for the parts of Obsidian that exist at runtime but aren't in its
// published typings. Declared once here, so call sites stay type-checked
// instead of casting to `any`. Everything is optional: these are private and
// can change, so callers must keep their `?.` guards.
import { moment, type Menu } from "obsidian";

/** A note's frontmatter: any key, unknown value. Narrow before use. */
export type Fm = Record<string, unknown>;

export interface InternalSetting {
  open?: () => void;
  close?: () => void;
  openTabById?: (id: string) => unknown;
  activeTab?: { id?: string; containerEl?: HTMLElement } | null;
  modalEl?: HTMLElement;
  containerEl?: HTMLElement;
}

export interface InternalCommands {
  commands?: Record<string, { id?: string; name?: string; icon?: string }>;
  executeCommandById?: (id: string) => boolean;
}

declare module "obsidian" {
  interface App {
    commands?: InternalCommands;
    setting?: InternalSetting;
    internalPlugins?: { plugins?: Record<string, { enabled?: boolean; instance?: unknown } | undefined> };
  }
  interface MenuItem {
    /** Turns the item into a parent and returns its submenu. */
    setSubmenu?: () => Menu;
  }
  interface Vault {
    getConfig?: (key: string) => unknown;
  }
  interface MetadataCache {
    getTags?: () => Record<string, number>;
  }
}

/** The part of a moment value Stashpad uses. */
export interface MomentValue {
  format(fmt?: string): string;
  fromNow(): string;
  isValid(): boolean;
  valueOf(): number;
  startOf(unit: string): MomentValue;
}

/** Obsidian's bundled `moment`. Its typings expose it as a namespace, which
 *  isn't callable. */
export const momentFn = moment as unknown as (value?: unknown, format?: string) => MomentValue;
