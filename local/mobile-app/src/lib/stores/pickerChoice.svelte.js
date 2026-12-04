import { Capacitor } from '@capacitor/core';
import { listPickerApps, loadPickerChoice, savePickerChoice } from '$lib/mobile/media.js';

/**
 * Which app "Choose files" opens on Android: the Files picker or an app such as Gallery.
 *
 * The phone asks once, with a sheet listing the apps that can hand over photos and videos,
 * and remembers the answer. Off-device (a browser) there is nothing to choose.
 */
export class PickerChoice {
  /** False in a browser, where the standard file input is used. */
  canChoose = Capacitor.isNativePlatform();

  /** `{ packageName, label }`, where packageName null means Android's Files picker; null until chosen. */
  current = $state(null);

  /** Whether the choosing sheet is open. */
  sheetOpen = $state(false);

  /** The apps listed in the sheet, loaded the first time it opens. */
  apps = $state([]);
  appsLoading = $state(false);

  constructor() {
    this.current = this.canChoose ? loadPickerChoice() : null;
  }

  /** True when "Choose files" must ask first. */
  get needsChoice() {
    return this.canChoose && !this.current;
  }

  /** The line under the button: the chosen app's name, null when not chosen, undefined in a browser. */
  get label() {
    return this.canChoose ? (this.current?.label ?? null) : undefined;
  }

  /** Opens the sheet, loading the list of apps the first time. */
  async openSheet() {
    this.sheetOpen = true;
    if (this.apps.length > 0 || this.appsLoading) {
      return;
    }

    this.appsLoading = true;
    try {
      this.apps = await listPickerApps();
    } catch (error) {
      console.error('Could not list picker apps', error);
    } finally {
      this.appsLoading = false;
    }
  }

  /** Remembers the app picked in the sheet and closes it. */
  choose(choice) {
    this.current = choice;
    savePickerChoice(choice);
    this.sheetOpen = false;
  }

  /** Forgets the choice, e.g. when that app is gone, so the next pick asks again. */
  forget() {
    this.current = null;
    savePickerChoice(null);
  }
}
