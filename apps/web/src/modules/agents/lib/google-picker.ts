/**
 * Google Picker (issue #822): the owner chooses Drive files, browsing into
 * folders, which grants the app's `drive.file` access to exactly those.
 * Folders themselves are not selectable: under `drive.file` a picked folder
 * grants nothing inside it. Loaded on demand from Google; tests mock this
 * module.
 */

const GAPI_URL = "https://apis.google.com/js/api.js";
const GOOGLE_FOLDER_MIME = "application/vnd.google-apps.folder";
/** What can be imported (the API's list), plus folders. */
const PICKABLE_MIMES = [
  "application/vnd.google-apps.document",
  "text/plain",
  "text/markdown",
  GOOGLE_FOLDER_MIME,
].join(",");

export interface PickerSession {
  accessToken: string;
  apiKey: string;
  appId: string;
}

export interface PickedDriveItem {
  id: string;
  name: string;
  isFolder: boolean;
}

interface PickerDoc {
  id: string;
  name?: string;
  mimeType?: string;
}

interface PickerCallbackData {
  action: string;
  docs?: PickerDoc[];
}

interface DocsView {
  setIncludeFolders(value: boolean): DocsView;
  setSelectFolderEnabled(value: boolean): DocsView;
  setMimeTypes(value: string): DocsView;
}

interface Picker {
  setVisible(value: boolean): void;
  dispose(): void;
}

interface PickerBuilder {
  setAppId(value: string): PickerBuilder;
  setOAuthToken(value: string): PickerBuilder;
  setDeveloperKey(value: string): PickerBuilder;
  setLocale(value: string): PickerBuilder;
  setMaxItems(value: number): PickerBuilder;
  addView(view: DocsView): PickerBuilder;
  enableFeature(feature: string): PickerBuilder;
  setCallback(callback: (data: PickerCallbackData) => void): PickerBuilder;
  build(): Picker;
}

interface PickerNamespace {
  DocsView: new (viewId?: string) => DocsView;
  PickerBuilder: new () => PickerBuilder;
  Feature: { MULTISELECT_ENABLED: string; SUPPORT_DRIVES: string };
  Action: { PICKED: string; CANCEL: string };
}

declare global {
  interface Window {
    gapi?: { load(name: string, callback: () => void): void };
    google?: { picker?: PickerNamespace };
  }
}

let loading: Promise<PickerNamespace> | null = null;

/**
 * Opens the picker; resolves with what the owner chose ([] on cancel).
 * At most `maxItems` (the API's per-import limit).
 */
export async function openGooglePicker(
  session: PickerSession,
  options: { locale: string; maxItems: number },
): Promise<PickedDriveItem[]> {
  const picker = await loadPicker();
  return new Promise((resolve) => {
    const view = new picker.DocsView()
      .setIncludeFolders(true)
      .setSelectFolderEnabled(false)
      .setMimeTypes(PICKABLE_MIMES);
    const instance = new picker.PickerBuilder()
      .setAppId(session.appId)
      .setOAuthToken(session.accessToken)
      .setDeveloperKey(session.apiKey)
      .setLocale(options.locale)
      .setMaxItems(options.maxItems)
      .addView(view)
      .enableFeature(picker.Feature.MULTISELECT_ENABLED)
      .enableFeature(picker.Feature.SUPPORT_DRIVES)
      .setCallback((data) => {
        if (data.action === picker.Action.CANCEL) {
          instance.dispose();
          resolve([]);
          return;
        }
        if (data.action !== picker.Action.PICKED) return;
        instance.dispose();
        resolve(
          (data.docs ?? []).map((doc) => ({
            id: doc.id,
            name: doc.name?.trim() || doc.id,
            isFolder: doc.mimeType === GOOGLE_FOLDER_MIME,
          })),
        );
      })
      .build();
    instance.setVisible(true);
  });
}

function loadPicker(): Promise<PickerNamespace> {
  loading ??= new Promise<PickerNamespace>((resolve, reject) => {
    const onGapi = () => {
      const gapi = window.gapi;
      if (!gapi) return reject(new Error("Google API did not load"));
      gapi.load("picker", () => {
        const picker = window.google?.picker;
        if (picker) resolve(picker);
        else reject(new Error("Google Picker did not load"));
      });
    };
    if (window.gapi) return onGapi();
    const script = document.createElement("script");
    script.src = GAPI_URL;
    script.async = true;
    script.addEventListener("load", onGapi, { once: true });
    script.addEventListener(
      "error",
      () => reject(new Error("Google API did not load")),
      { once: true },
    );
    document.head.append(script);
  }).catch((error: unknown) => {
    // A failed load can be retried.
    loading = null;
    throw error;
  });
  return loading;
}
