import { pixelUrl, type Pixels } from "./assets";
import { API_BASE } from "../api";

type Area = "login" | "admin" | "user";
type Mode = "system" | "light" | "dark";
type Settings = {
  layout: string;
  theme: string;
  defaultMode: Mode;
  allowModeSelection: boolean;
  allowThemeSelection: boolean;
};
type Theme = { light: string; dark: string; radius?: number };
export interface Brand {
  revision?: number;
  published?: boolean;
  productName: string;
  organizationName: string;
  locale: "ru" | "en";
  logo?: string;
  logoFile?: string;
  fileLogo?: string;
  favicon?: string;
  pixels?: Pixels;
  setupNotes?: Partial<Record<"ru" | "en", string>>;
  supportUrl?: string;
  instructionsUrl?: string;
  appearance: Record<Area, Settings>;
  themes: Record<string, Theme>;
}
const defaults = (layout: string): Settings => ({
  layout,
  theme: "default",
  defaultMode: "system",
  allowModeSelection: true,
  allowThemeSelection: true,
});
export const defaultBrand: Brand = {
  productName: "The One VPN",
  organizationName: "",
  locale: "ru",
  appearance: {
    login: defaults("centered"),
    user: defaults("minimal"),
    admin: defaults("dashboard"),
  },
  themes: { ocean: { light: "#2458a4", dark: "#a3caff" } },
};

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid brand");
}
function object(
  value: unknown,
  keys?: string[],
): asserts value is Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  if (keys) check(Object.keys(value).every((k) => keys.includes(k)));
}
function luminance(value: unknown) {
  check(typeof value === "string" && /^#[a-f0-9]{6}$/i.test(value));
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(value.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
}
export function accentWarnings(light: unknown, dark: unknown) {
  return {
    light: luminance("#f3f6f6") / luminance(light) < 4.5,
    dark: luminance(dark) / luminance("#142528") < 4.5,
  };
}
export function readableAccent(hex: string, mode: "light" | "dark") {
  const target = mode === "light" ? 0 : 255;
  const rgb = [1,3,5].map(i => parseInt(hex.slice(i,i+2),16));
  for (let step = 0; step <= 255; step++) {
    const color = "#" + rgb.map(c => Math.round(c + (target-c)*step/255).toString(16).padStart(2,"0")).join("");
    if (!accentWarnings(color,color)[mode]) return color;
  }
  return hex;
}
const layouts = {
  login: ["centered", "compact", "split"],
  user: ["minimal", "compact", "dashboard"],
  admin: ["dashboard", "compact"],
};
export function validate(raw: unknown): Brand {
  object(raw, [
    "productName",
    "organizationName",
    "logo",
    "locale",
    "supportUrl",
    "instructionsUrl",
    "setupNotes",
    "themes",
    "appearance",
  ]);
  const brand = structuredClone(defaultBrand);
  for (const field of ["productName", "organizationName"] as const) {
    const name = raw[field];
    if (name === undefined) continue;
    check(
      typeof name === "string" &&
        name.trim() &&
        name.length <= 64 &&
        !/[<>\u0000-\u001f]/.test(name),
    );
    brand[field] = name.trim();
  }
  if (raw.locale !== undefined) {
    check(raw.locale === "ru" || raw.locale === "en");
    brand.locale = raw.locale;
  }
  for (const field of ["supportUrl", "instructionsUrl"] as const) {
    const url = raw[field];
    if (url === undefined) continue;
    check(
      typeof url === "string" &&
        url.length <= 512 &&
        url.startsWith("https://"),
    );
    const parsed = new URL(url);
    check(!parsed.username && !parsed.password);
    brand[field] = parsed.href;
  }
  const themes = raw.themes === undefined ? {} : raw.themes;
  object(themes);
  check(Object.keys(themes).length <= 12);
  for (const [id, palette] of Object.entries(themes)) {
    check(
      /^[a-z][a-z0-9-]{0,30}$/.test(id) &&
        id !== "default" &&
        !(id in Object.prototype),
    );
    object(palette, ["light", "dark", "radius"]);
    const warnings = accentWarnings(palette.light, palette.dark);
    check(!warnings.light && !warnings.dark);
    const radius = palette.radius;
    check(
      radius === undefined ||
        (typeof radius === "number" &&
          Number.isInteger(radius) &&
          radius >= 0 &&
          radius <= 24),
    );
    brand.themes[id] = palette as Theme;
  }
  if (raw.appearance !== undefined) {
    object(raw.appearance, Object.keys(layouts));
    for (const area of Object.keys(raw.appearance) as Area[]) {
      const settings = raw.appearance[area];
      object(settings, Object.keys(brand.appearance[area]));
      const next = { ...brand.appearance[area], ...settings };
      check(
        layouts[area].includes(next.layout) &&
          ["light", "dark", "system"].includes(next.defaultMode),
      );
      check(
        typeof next.theme === "string" &&
          (next.theme === "default" || Object.hasOwn(brand.themes, next.theme)),
      );
      check(
        typeof next.allowThemeSelection === "boolean" &&
          typeof next.allowModeSelection === "boolean",
      );
      brand.appearance[area] = next;
    }
  }
  if (raw.setupNotes !== undefined) {
    object(raw.setupNotes, ["ru", "en"]);
    brand.setupNotes = {};
    for (const lang of ["ru", "en"] as const) {
      const note = raw.setupNotes[lang];
      if (note !== undefined) {
        check(
          typeof note === "string" &&
            note.length <= 600 &&
            !/[<>\u0000-\u0009\u000b\u000c\u000e-\u001f]/.test(note),
        );
        brand.setupNotes[lang] = note.trim();
      }
    }
  }
  if (raw.logo !== undefined) {
    check(
      typeof raw.logo === "string" && /^[a-z0-9_-]{1,60}\.png$/i.test(raw.logo),
    );
    brand.logoFile = raw.logo;
    brand.logo = "/branding/" + raw.logo;
  }
  return brand;
}
async function fetchLocal(url: string, max: number) {
  const res = await fetch(url, {
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(3500),
  });
  check(res.ok && Number(res.headers.get("content-length")) <= max);
  const bytes = new Uint8Array(await res.arrayBuffer());
  check(bytes.length <= max);
  return bytes;
}
async function fileBrand(): Promise<Brand> {
  try {
    const bytes = await fetchLocal("/branding/config.json", 32768);
    const brand = validate(JSON.parse(new TextDecoder().decode(bytes)));
    if (brand.logo) {
      const png = await fetchLocal(brand.logo, 262144);
      check([137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => png[i] === v));
      const view = new DataView(png.buffer);
      check(view.getUint32(16) <= 2048 && view.getUint32(20) <= 2048);
      const blob = new Blob([png], { type: "image/png" });
      const image = await createImageBitmap(blob);
      image.close();
      brand.logo = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    }
    return brand;
  } catch {
    console.warn("Brand unavailable; using built-in appearance.");
    return defaultBrand;
  }
}
// Never derive a write revision from a failed public read.
export async function loadBrand():Promise<Brand>{
 const [file,remote]=await Promise.all([fileBrand(),fetchLocal(`${API_BASE}/api/branding`,131072).catch(()=>null)]);
 if(!remote)return file;
 try {
  const data=JSON.parse(new TextDecoder().decode(remote));
  object(data,['revision','settings']);
  const {revision,settings}=data;
  check(typeof revision==='number' && Number.isSafeInteger(revision) && revision>=0);
  if(settings===null)return {...file,revision,published:false};
  object(settings,['productName','organizationName','light','dark','setupNotes','supportUrl','instructionsUrl','logoRgba','iconRgba']);
  const {light,dark,productName,organizationName,setupNotes,supportUrl,instructionsUrl}=settings;
  const checked=validate({productName,organizationName:organizationName||undefined,setupNotes,supportUrl:supportUrl||undefined,instructionsUrl:instructionsUrl||undefined,themes:{overlay:{light,dark}}});
  const key=userThemeKey(file);
  const pixels: Pixels = {};
  if (settings.logoRgba !== undefined || settings.iconRgba !== undefined) {
    for (const asset of ["logoRgba", "iconRgba"] as const) {
      const raw = settings[asset];
      if (raw === undefined) continue;
      check(typeof raw === "string");
      pixels[asset] = raw;
    }
  }
  const logo = pixels.logoRgba === undefined ? file.logo : pixelUrl(pixels.logoRgba, "logoRgba");
  const favicon = pixels.iconRgba === undefined ? undefined : pixelUrl(pixels.iconRgba, "iconRgba");
  return {...file,revision,published:true,pixels,logo,fileLogo:file.logo,favicon,productName:checked.productName,organizationName:checked.organizationName,setupNotes:checked.setupNotes,supportUrl:checked.supportUrl,instructionsUrl:checked.instructionsUrl,
   appearance:{...file.appearance,user:{...file.appearance.user,theme:key}},
   themes:{...file.themes,[key]:{...file.themes[file.appearance.user.theme],...checked.themes.overlay}}};
 }catch{return file}
}

export function userThemeKey(brand:Brand){
 let key='portal-user';
 for(let n=1;Object.hasOwn(brand.themes,key);n++){
  if(brand.appearance.user.theme===key && brand.appearance.login.theme!==key && brand.appearance.admin.theme!==key)break;
  key=`portal-user-${n}`;
 }
 return key;
}

// Payload accepted by POST /api/admin/branding; derived from the live employee theme.
export function publishPayload(brand:Brand,light:string,dark:string){

 return {productName:brand.productName,organizationName:brand.organizationName,
  setupNotes:brand.setupNotes??{ru:'',en:''},
  supportUrl:brand.supportUrl??'',instructionsUrl:brand.instructionsUrl??'',
  light,dark,...brand.pixels};
}
export function applyBrand(
  brand: Brand,
  area: Area,
  mode: Mode,
  theme?: string,
) {
  const icon = document.createElement("link");
  if (brand.favicon) {
    icon.rel = "icon";
    icon.href = brand.favicon;
    document.head.append(icon);
  }
  const el = document.documentElement;
  const settings = brand.appearance[area];
  const palette =
    brand.themes[
      settings.allowThemeSelection && theme ? theme : settings.theme
    ];
  const selected = settings.allowModeSelection ? mode : settings.defaultMode;
  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  const update = () => {
    const effective =
      selected === "system" ? (media?.matches ? "dark" : "light") : selected;
    el.dataset.mode = effective;
    el.dataset.layout = settings.layout;
    if (palette) el.style.setProperty("--accent", palette[effective]);
    if (palette?.radius !== undefined)
      el.style.setProperty("--radius", `${palette.radius}px`);
  };
  update();
  if (selected === "system") media?.addEventListener("change", update);
  return () => {
    media?.removeEventListener("change", update);
    icon.remove();
    delete el.dataset.mode;
    delete el.dataset.layout;
    el.style.removeProperty("--accent");
    el.style.removeProperty("--radius");
  };
}