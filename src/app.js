import { AudioEngine } from "./audio-engine.js?v=20261211-talking-lease-1";
import { AvatarRenderer, mergeRoomMemberOverrides, resolveRoomAvatarLayouts, resolveRoomBackgroundPreferences, sortRoomMembers } from "./avatar-renderer.js?v=20261121-collab-room-composite-1";

const $ = (id) => document.getElementById(id);
const viewIds = ["loginGate", "editorView", "collaborationView", "adminView", "overlayView"];
const menus = [
  { id: "audio", icon: "♫", label: "Audio", title: "Audio" },
  { id: "effects", icon: "✧", label: "Visual +", title: "Visual +" },
  { id: "avatar", icon: "▧", label: "Avatar", title: "Avatar" },
  { id: "accessories", icon: "♢", label: "Aksesoris", title: "Aksesoris" },
  { id: "about", icon: "ⓘ", label: "About", title: "About Vio Studio" },
  { id: "collaboration", icon: "◎", label: "GO Collaboration", title: "GO Collaboration" },
  { id: "tester", icon: "⚗", label: "Test Lab", title: "Test Lab", roles: ["admin", "tester"] },
  { id: "admin", icon: "⬡", label: "Admin Center", title: "Admin Control Center", roles: ["admin"] },
];

let config = null;
let supabase = null;
let currentUser = null;
let activeMenu = "about";
let audio = null;
let avatarRenderer = null;
let currentRoom = null;
let roomChannel = null;
let roomMembers = [];
let currentMicState = "idle";
let assetUrls = { idle: null, talking: null, blink: null, talking_blink: null };
let characterAccessories = [];
let selectedAccessoryId = null;
let accessoryDragState = null;
const accessorySaveTimers = new Map();
let characterLibrary = [];
let activeCharacterId = null;
let activeMakeupEffect = null;
let characterDeleteDialog = null;
let avatarScalePercent = 0;
let profilePreferences = { scale: 1, avatarScalePercent: 0, outputWidth: 500, outputHeight: 500, sensitivity: 1, boostDb: 6, deviceId: "" };
let roomOverrides = { scale: 1, x: 0, y: 0, sensitivity: 1, boostDb: 6, deviceId: "", showGrid: false, showCenterGuide: false };
let renderFrame = 0;
let lastRoomStageFrame = 0;
let playerSequence = 0;
let playerStateWriteChain = Promise.resolve();
let playerHeartbeatTimer = 0;
let lastHeartbeatDbWriteAt = 0;
let layoutSequence = 0;
let roomLayoutSaveTimer = 0;
let roomLayoutSaveInFlight = null;
let lastPersistedRoomLayoutSignature = "";
let activeSupportSession = null;
let micEnabled = false;
let generatedOverlayUrl = "";
let overlayGenerationBusy = false;
let toastTimer = 0;
const remotePlayerStates = new Map();
const remotePlayerSequences = new Map();
const remoteLayoutSequences = new Map();
const roomPreviewImages = new Map();
const roomPreviewRenderers = new Map();
let roomBackgroundRenderer = null;
let roomBackgroundProfileKey = "";

function showMessage(target, message, type = "info") {
  const el = $(target);
  if (!el) return;
  el.textContent = message;
  el.dataset.type = type;
}

function setBadge(text, live = false) {
  const badge = $("connectionBadge");
  badge.textContent = text;
  badge.className = `status-pill ${live ? "status-live" : "status-neutral"}`;
}

function showView(id) {
  // A missing optional view must not interrupt navigation to the main workspace.
  for (const viewId of viewIds) {
    const view = $(viewId);
    if (view) view.hidden = viewId !== id;
  }
  const roomButton = $("topRoomButton");
  if (roomButton) roomButton.hidden = !(currentUser && id === "editorView");
}

function allowedMenus(role) {
  return menus.filter(item => !item.roles || item.roles.includes(role));
}

function renderNavigation() {
  const nav = $("navigation");
  if (nav) {
    nav.replaceChildren();
    for (const item of allowedMenus(currentUser?.role || "guest")) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `nav-item ${activeMenu === item.id ? "active" : ""}`;
      button.dataset.menu = item.id;
      button.innerHTML = `<span class="nav-icon" aria-hidden="true">${item.icon}</span><span class="nav-label">${item.label}</span>`;
      button.title = item.label;
      button.addEventListener("click", () => selectMenu(item.id));
      nav.append(button);
    }
  }

  // Logout is already in .sidebar-bottom in index.html. Never move it between
  // DOM parents during rendering: doing so can break a partially updated layout.
  const logoutButton = $("logoutButton");
  if (logoutButton) logoutButton.hidden = !currentUser;
  const accountName = $("accountName");
  if (accountName) accountName.textContent = currentUser?.username || "Not signed in";
  const accountRole = $("accountRole");
  if (accountRole) accountRole.textContent = currentUser?.role || "Guest";
  const accountInitial = $("accountInitial");
  if (accountInitial) accountInitial.textContent = (currentUser?.username || "?").slice(0, 1).toUpperCase();
}

function setMobileMenuOpen(open) {
  const app = $("app");
  const sidebar = $("sidebar");
  if (!app || !sidebar) return;
  app.classList.toggle("mobile-menu-open", !!open);
  sidebar.classList.toggle("is-collapsed", !open);
  const backdrop = $("mobileMenuBackdrop");
  if (backdrop) backdrop.hidden = !open;
  const menuButton = $("mobileMenuButton");
  if (menuButton) menuButton.setAttribute("aria-expanded", String(!!open));
  const toggle = $("sidebarToggle");
  if (toggle) {
    toggle.textContent = open ? "‹" : "›";
    toggle.title = open ? "Close navigation" : "Expand sidebar";
    toggle.setAttribute("aria-label", toggle.title);
  }
}

function closeMobileMenu() {
  if ($("app")?.classList.contains("mobile-menu-open")) setMobileMenuOpen(false);
}

function updateMobileDock(target) {
  const nav = $("mobileBottomNav");
  if (!nav) return;
  for (const button of nav.querySelectorAll("[data-dock-target]")) {
    const active = button.dataset.dockTarget === target;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}

function focusSettingsSection(sectionId) {
  requestAnimationFrame(() => {
    const section = $(sectionId);
    if (!section) return;
    section.open = true;
    section.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

function selectMobileDock(target) {
  switch (target) {
    case "audio": selectMenu("audio"); break;
    case "effects": selectMenu("effects"); break;
    case "avatar": selectMenu("avatar"); break;
    case "accessories": selectMenu("accessories"); break;
    case "about": selectMenu("about"); break;
    default: break;
  }
}

function selectMenu(menuId, dockTarget = null) {
  if (menuId === "collaboration") {
    openRoomChooser();
    return;
  }
  if (menuId === "admin" && currentUser?.role !== "admin") return;
  if (menuId === "tester" && !["admin", "tester"].includes(currentUser?.role)) return;

  closeMobileMenu();
  activeMenu = menuId;
  const meta = menus.find(item => item.id === menuId);
  if (dockTarget) updateMobileDock(dockTarget);
  else if (menuId === "about") updateMobileDock("about");
  else if (menuId === "audio") updateMobileDock("audio");
  else if (menuId === "effects") updateMobileDock("effects");
  else if (menuId === "avatar") updateMobileDock("avatar");
  else if (menuId === "accessories") updateMobileDock("accessories");
  else updateMobileDock("");

  // Reveal the requested view before touching optional navigation/settings UI.
  // This prevents a sidebar DOM mismatch from leaving the whole app blank.
  if (menuId === "admin") {
    showView("adminView");
    const pageTitle = $("pageTitle");
    if (pageTitle) pageTitle.textContent = "Admin Control Center";
    renderNavigation();
    loadAdminOverview();
    return;
  }

  showView("editorView");
  const pageTitle = $("pageTitle");
  if (pageTitle) pageTitle.textContent = meta?.title || "Workspace";
  renderNavigation();

  try {
    renderSettings(menuId);
  } catch (error) {
    console.error("Vio Studio settings render error:", error);
    const content = $("settingsContent");
    if (content) content.textContent = `Panel settings gagal dimuat: ${error.message}`;
    showToast(`Workspace terbuka, tetapi panel pengaturan gagal dimuat: ${error.message}`, "error");
  }
}

function settingField(label, id, value, hint = "", type = "text") {
  const wrap = document.createElement("div");
  wrap.className = "setting-field";
  const labelEl = document.createElement("label");
  labelEl.htmlFor = id;
  labelEl.textContent = label;
  const input = document.createElement("input");
  input.id = id;
  input.className = type === "range" ? "range-input" : "text-input";
  input.type = type;
  input.value = value;
  wrap.append(labelEl, input);
  if (hint) {
    const small = document.createElement("small");
    small.className = "hint";
    small.textContent = hint;
    wrap.append(small);
  }
  return wrap;
}

function actionButton(text, onClick, primary = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `button ${primary ? "button-primary" : "button-quiet"}`;
  button.textContent = text;
  button.addEventListener("click", onClick);
  return button;
}

function makeSettingsAccordion(title, subtitle = "") {
  const details = document.createElement("details");
  details.className = "settings-accordion";
  const summary = document.createElement("summary");
  const copy = document.createElement("span");
  copy.className = "accordion-copy";
  const heading = document.createElement("strong");
  heading.textContent = title;
  copy.append(heading);
  if (subtitle) {
    const hint = document.createElement("small");
    hint.textContent = subtitle;
    copy.append(hint);
  }
  const chevron = document.createElement("span");
  chevron.className = "accordion-chevron";
  chevron.textContent = "›";
  summary.append(copy, chevron);
  details.append(summary);
  const body = document.createElement("div");
  body.className = "accordion-body";
  details.append(body);
  return { details, body };
}

function showAppToast(message, type = "success") {
  if (typeof showToast === "function") return showToast(message, type);
  showMessage("loginMessage", message, type);
}

async function refreshCharacterLibrary() {
  const result = await api("character_library");
  characterLibrary = result.characters || [];
  activeCharacterId = result.active_character_id || null;
  return characterLibrary;
}

async function loadActiveCharacterAssets() {
  const result = await api("my_assets");
  activeCharacterId = result.character_id || activeCharacterId;
  assetUrls = { idle: null, talking: null, blink: null, talking_blink: null, ...(result.assets || {}) };
  characterAccessories = result.accessories || [];
  if (result.background) profilePreferences.background = result.background;
  drawPreview();
  renderAccessorySettingsList();
  renderAccessoryQuickScales();
  return result;
}

async function switchActiveCharacter(characterId) {
  await api("set_active_character", { character_id: characterId });
  activeCharacterId = characterId;
  await loadActiveCharacterAssets();
  await refreshCharacterLibrary();
  renderSettings("character");
  showAppToast("Avatar aktif berhasil diganti");
  if (currentRoom) {
    await loadRoomMembers();
    await broadcastMemberAssetsUpdated();
  }
}

async function createCharacterDraft() {
  const result = await api("create_character_draft");
  activeCharacterId = result.character.id;
  await refreshCharacterLibrary();
  assetUrls = { idle: null, talking: null, blink: null, talking_blink: null };
  characterAccessories = [];
  selectedAccessoryId = null;
  drawPreview();
  renderAccessorySettingsList();
  renderAccessoryQuickScales();
  renderSettings("character");
  showAppToast("Draft avatar baru dibuat");
}

async function saveCurrentCharacter() {
  if (!activeCharacterId) {
    await refreshCharacterLibrary();
    if (!activeCharacterId) throw new Error("Draft avatar belum tersedia.");
  }
  const result = await api("save_character", { character_id: activeCharacterId });
  await refreshCharacterLibrary();
  renderSettings("character");
  showAppToast(result.already_saved ? "Perubahan avatar sudah tersimpan otomatis" : `${result.character.name} berhasil disimpan`);
}

function openCharacterDeleteDialog() {
  if (!characterDeleteDialog) {
    characterDeleteDialog = document.createElement("dialog");
    characterDeleteDialog.className = "modal character-delete-dialog";
    characterDeleteDialog.innerHTML = `
      <div class="modal-heading">
        <div><p class="eyebrow">AVATAR LIBRARY</p><h2>Hapus karakter</h2></div>
        <button class="icon-button character-dialog-close" type="button" aria-label="Tutup">×</button>
      </div>
      <div class="character-delete-list"></div>`;
    characterDeleteDialog.querySelector(".character-dialog-close").addEventListener("click", () => characterDeleteDialog.close());
    characterDeleteDialog.addEventListener("click", event => {
      if (event.target === characterDeleteDialog) characterDeleteDialog.close();
    });
    document.body.append(characterDeleteDialog);
  }
  const list = characterDeleteDialog.querySelector(".character-delete-list");
  list.replaceChildren();
  const saved = characterLibrary.filter(item => item.is_saved);
  if (!saved.length) {
    const empty = document.createElement("p");
    empty.className = "muted character-empty";
    empty.textContent = "Belum ada karakter tersimpan.";
    list.append(empty);
  }
  for (const character of saved) {
    const row = document.createElement("div");
    row.className = "character-delete-row";
    const image = document.createElement("img");
    image.alt = "";
    image.src = character.preview || "";
    image.hidden = !character.preview;
    const fallback = document.createElement("span");
    fallback.className = "character-thumb-fallback";
    fallback.textContent = "✧";
    fallback.hidden = !!character.preview;
    const name = document.createElement("strong");
    name.textContent = character.name;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-button delete-icon-button";
    remove.setAttribute("aria-label", `Hapus ${character.name}`);
    remove.title = `Hapus ${character.name}`;
    remove.textContent = "🗑";
    remove.addEventListener("click", async () => {
      remove.disabled = true;
      try {
        const result = await api("delete_character", { character_id: character.id });
        activeCharacterId = result.active_character_id || null;
        await refreshCharacterLibrary();
        await loadActiveCharacterAssets();
        openCharacterDeleteDialog();
        renderSettings("character");
        if (currentRoom) {
          await loadRoomMembers();
          await broadcastMemberAssetsUpdated();
        }
        showAppToast(`${character.name} dihapus`);
      } catch (error) {
        remove.disabled = false;
        showAppToast(`Gagal menghapus karakter: ${error.message}`, "error");
      }
    });
    const copy = document.createElement("div");
    copy.className = "character-delete-copy";
    copy.append(name, document.createTextNode(character.is_active ? "Sedang digunakan" : "Avatar tersimpan"));
    const thumb = document.createElement("div");
    thumb.className = "character-delete-thumb";
    thumb.append(image, fallback);
    row.append(thumb, copy, remove);
    list.append(row);
  }
  if (!characterDeleteDialog.open) characterDeleteDialog.showModal();
}

function buildExpressionUploadTile(state, labelText) {
  const tile = document.createElement("div");
  tile.className = "expression-upload-tile";
  tile.dataset.expression = state;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/png,image/webp";
  input.hidden = true;
  input.setAttribute("aria-label", `Upload ${labelText}`);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "expression-upload-button";
  button.setAttribute("aria-label", `Tambah ${labelText}`);
  const preview = document.createElement("img");
  preview.className = "expression-upload-preview";
  preview.alt = labelText;
  const plus = document.createElement("span");
  plus.className = "expression-upload-plus";
  plus.textContent = "+";
  const caption = document.createElement("span");
  caption.className = "expression-upload-caption";
  caption.textContent = labelText;
  button.append(preview, plus, caption);
  const updatePreview = () => {
    const src = assetUrls[state];
    preview.hidden = !src;
    plus.hidden = !!src;
    preview.src = src || "";
    tile.classList.toggle("has-image", !!src);
  };
  button.addEventListener("click", () => input.click());
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    await uploadCharacterAsset(state, file);
    updatePreview();
  });
  tile.append(input, button);
  updatePreview();
  return tile;
}

function renderAvatarWorkspace(content) {
  const characterGroup = makeSettingsAccordion("Avatar library", "Avatar tersimpan dan ekspresi PNG");
  const selectorField = document.createElement("div");
  selectorField.className = "setting-field character-selector-field";
  const selectorLabel = document.createElement("label");
  selectorLabel.textContent = "Avatar tersimpan";
  selectorLabel.htmlFor = "savedCharacterSelect";
  const select = document.createElement("select");
  select.id = "savedCharacterSelect";
  select.className = "select-input";
  const saved = characterLibrary.filter(item => item.is_saved);
  const active = characterLibrary.find(item => item.id === activeCharacterId);
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = saved.length ? "Pilih avatar tersimpan" : "Belum ada karakter";
  placeholder.disabled = true;
  placeholder.selected = !active?.is_saved;
  select.append(placeholder);
  for (const character of saved) {
    const option = document.createElement("option");
    option.value = character.id;
    option.textContent = character.name;
    option.selected = character.id === activeCharacterId;
    select.append(option);
  }
  if (active && !active.is_saved) {
    const draft = document.createElement("option");
    draft.value = active.id;
    draft.textContent = "Draft baru · belum disimpan";
    draft.selected = true;
    select.append(draft);
  }
  const createOption = document.createElement("option");
  createOption.value = "__new_avatar__";
  createOption.textContent = "＋ Buat avatar baru";
  select.append(createOption);
  select.addEventListener("change", async () => {
    const value = select.value;
    try {
      if (value === "__new_avatar__") await createCharacterDraft();
      else if (value) await switchActiveCharacter(value);
    } catch (error) {
      showAppToast(`Tidak dapat mengganti avatar: ${error.message}`, "error");
      renderSettings("avatar");
    }
  });
  selectorField.append(selectorLabel, select);

  const uploadTitle = document.createElement("p");
  uploadTitle.className = "muted";
  uploadTitle.textContent = "Tekan tombol + untuk menambahkan ekspresi. Setelah diunggah, file tampil sebagai thumbnail tanpa nama file.";
  const uploadGrid = document.createElement("div");
  uploadGrid.className = "expression-upload-grid";
  for (const [state, label] of [["idle","Idle"],["talking","Talking"],["blink","Blink"],["talking_blink","Talking Blink"]]) {
    uploadGrid.append(buildExpressionUploadTile(state, label));
  }
  const characterActions = document.createElement("div");
  characterActions.className = "character-action-row";
  characterActions.append(
    actionButton("Simpan karakter", () => saveCurrentCharacter().catch(error => showAppToast(error.message, "error")), true),
    actionButton("Hapus karakter", openCharacterDeleteDialog)
  );

  const uploadCard = document.createElement("div");
  uploadCard.className = "character-upload-section";
  uploadCard.append(selectorField, uploadTitle, uploadGrid, characterActions);
  characterGroup.body.append(uploadCard);

  const main = makeSettingsAccordion("Main Settings", "Gerakan avatar, mirror, dan resolusi output");
  const motion = document.createElement("div");
  motion.className = "setting-grid";
  const fields = [
    ["bounce", "Talking bounce", 0, 0.12, 0.005, 0.035],
    ["squash", "Talking squash", 0, 0.25, 0.005, 0.07],
    ["bounceMs", "Bounce duration (ms)", 120, 600, 10, 240],
    ["idleBob", "Idle bob", 0, 0.03, 0.001, 0.006],
    ["sway", "Sway (degrees)", 0, 18, 0.5, 0],
    ["breathing", "Breathing (%)", 0, 8, 0.25, 0],
    ["blinkRate", "Blink rate", 1, 12, 0.5, 4],
    ["fps", "Preview FPS", 10, 60, 5, 30]
  ];
  for (const [key, label, min, max, step, defaultValue] of fields) {
    const field = settingField(label, `main_${key}`, String(profilePreferences[key] ?? defaultValue), "", "range");
    const input = field.querySelector("input");
    input.min = String(min); input.max = String(max); input.step = String(step);
    input.addEventListener("input", () => { profilePreferences[key] = Number(input.value); drawPreview(); });
    motion.append(field);
  }
  const scaleField = settingField("Default avatar scale", "avatarDefaultScale", String(profilePreferences.scale ?? 1), "Skala bawaan saat masuk room.", "range");
  const scaleInput = scaleField.querySelector("input");
  scaleInput.min = "0"; scaleInput.max = "2"; scaleInput.step = "0.05";
  scaleInput.addEventListener("input", () => {
    profilePreferences.scale = Number(scaleInput.value);
    profilePreferences.avatarScalePercent = Math.round((profilePreferences.scale - 1) * 100);
    avatarScalePercent = profilePreferences.avatarScalePercent;
    drawPreview();
  });

  const mirror = document.createElement("label");
  mirror.className = "check-field";
  const mirrorInput = document.createElement("input");
  mirrorInput.type = "checkbox";
  mirrorInput.checked = profilePreferences.mirror !== false;
  mirrorInput.addEventListener("change", () => { profilePreferences.mirror = mirrorInput.checked; drawPreview(); });
  mirror.append(mirrorInput, document.createTextNode("Mirror avatar"));
  motion.append(mirror);

  const resolutionTitle = document.createElement("h3");
  resolutionTitle.textContent = "Output resolution";
  const resolution = document.createElement("div");
  resolution.className = "setting-grid";
  const presetField = document.createElement("div");
  presetField.className = "setting-field";
  const presetLabel = document.createElement("label");
  presetLabel.textContent = "Preset";
  const preset = document.createElement("select");
  preset.className = "select-input";
  preset.innerHTML = '<option value="1080x1920">TikTok Portrait · 1080 × 1920</option><option value="720x1280">Portrait HD · 720 × 1280</option><option value="1920x1080">Landscape Full HD · 1920 × 1080</option><option value="1280x720">Landscape HD · 1280 × 720</option><option value="1080x1080">Square · 1080 × 1080</option><option value="500x500">Default Square · 500 × 500</option><option value="custom">Custom dimensions</option>';
  const key = `${Number(profilePreferences.outputWidth) || 500}x${Number(profilePreferences.outputHeight) || 500}`;
  preset.value = ["1080x1920","720x1280","1920x1080","1280x720","1080x1080","500x500"].includes(key) ? key : "custom";
  const widthField = settingField("Width (px)", "main_outputWidth", String(profilePreferences.outputWidth || 500));
  const width = widthField.querySelector("input"); width.type = "number"; width.min = "320"; width.max = "3840"; width.step = "1";
  const heightField = settingField("Height (px)", "main_outputHeight", String(profilePreferences.outputHeight || 500));
  const height = heightField.querySelector("input"); height.type = "number"; height.min = "320"; height.max = "3840"; height.step = "1";
  const applyResolution = () => {
    const nextWidth = Math.max(320, Math.min(3840, Math.round(Number(width.value) || 500)));
    const nextHeight = Math.max(320, Math.min(3840, Math.round(Number(height.value) || 500)));
    if (nextWidth * nextHeight > 8294400) return showAppToast("Resolusi melebihi batas 8,3 megapiksel.", "error");
    profilePreferences.outputWidth = nextWidth;
    profilePreferences.outputHeight = nextHeight;
    width.value = String(nextWidth); height.value = String(nextHeight);
    const nextKey = `${nextWidth}x${nextHeight}`;
    preset.value = ["1080x1920","720x1280","1920x1080","1280x720","1080x1080"].includes(nextKey) ? nextKey : "custom";
    drawPreview();
  };
  preset.addEventListener("change", () => {
    if (preset.value === "custom") return;
    const [nextWidth,nextHeight] = preset.value.split("x").map(Number);
    profilePreferences.outputWidth = nextWidth; profilePreferences.outputHeight = nextHeight;
    width.value = String(nextWidth); height.value = String(nextHeight);
    drawPreview();
  });
  width.addEventListener("change", applyResolution);
  height.addEventListener("change", applyResolution);
  presetField.append(presetLabel, preset);
  resolution.append(presetField, widthField, heightField);
  const save = actionButton("Simpan pengaturan avatar", saveAvatarPreferences, true);
  main.body.append(scaleField, motion, resolutionTitle, resolution, save);

  content.append(characterGroup.details, main.details);
}


function renderAccessoryWorkspace(content) {
  const accessorySection = document.createElement("section");
  accessorySection.className = "accessory-library";
  const accessoryHeading = document.createElement("div");
  accessoryHeading.className = "accessory-library-heading";
  const accessoryTitle = document.createElement("h3");
  accessoryTitle.textContent = "Accessories";
  const accessoryHint = document.createElement("p");
  accessoryHint.className = "muted";
  accessoryHint.textContent = "Tekan + untuk mengunggah, lalu geser aksesori langsung di jendela preview. Skala tiap aksesori tersedia di bawah indikator mikrofon.";
  accessoryHeading.append(accessoryTitle, accessoryHint);
  const accessoryInput = document.createElement("input");
  accessoryInput.type = "file";
  accessoryInput.accept = "image/png,image/webp";
  accessoryInput.multiple = true;
  accessoryInput.hidden = true;
  const accessoryAdd = document.createElement("button");
  accessoryAdd.type = "button";
  accessoryAdd.className = "accessory-add-tile";
  accessoryAdd.innerHTML = '<span>+</span><small>Tambah aksesori</small>';
  accessoryAdd.addEventListener("click", () => accessoryInput.click());
  accessoryInput.addEventListener("change", async () => {
    const files = [...(accessoryInput.files || [])];
    accessoryInput.value = "";
    await uploadCharacterAccessories(files);
  });
  const accessoryControls = document.createElement("div");
  accessoryControls.id = "accessorySettingsList";
  accessoryControls.className = "accessory-library-grid";
  accessorySection.append(accessoryHeading, accessoryInput, accessoryAdd, accessoryControls);
  content.append(accessorySection);
  renderAccessorySettingsList();
  renderAccessoryQuickScales();
}

function buildEffectDefaults(raw = {}) {
  const states = ["idle", "talking", "blink", "talking_blink"];
  const definitions = [
    ["filter", { intensity: 55, color: "#ffd7b8", filter: { hue: 0, saturation: 100, brightness: 100, contrast: 100, invert: 0, grayscale: 0, sepia: 0 } }],
    ["stroke", { intensity: 55, color: "#ffd7b8", thickness: 8, invert: false }],
    ["shadow", { intensity: 55, color: "#101010" }],
    ["bloom", { intensity: 55, color: "#ffd7b8" }],
    ["distort", { intensity: 20, color: "#ffd7b8" }],
    ["eagle", { intensity: 55, color: "#ffd7b8" }],
    ["shake", { intensity: 55, color: "#ffd7b8" }]
  ];
  const effects = {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : definitions.some(([key]) => raw[key]?.enabled),
    stickerEffectsEnabled: raw.stickerEffectsEnabled !== false
  };
  for (const [key, defaults] of definitions) {
    const old = key === "bloom" && !raw.bloom ? raw.glow || {} : raw[key] || {};
    const storedStates = Array.isArray(old.states) ? old.states.map(value => value === "talkingBlink" ? "talking_blink" : value) : states;
    const storedTargets = Array.isArray(old.targets) ? old.targets : ["avatar", "accessories"];
    effects[key] = {
      ...defaults, ...old,
      enabled: typeof old.enabled === "boolean" ? old.enabled : (effects.enabled && Object.keys(old).length > 0),
      states: storedStates.includes("all") ? states : storedStates.filter(value => states.includes(value)),
      targets: storedTargets.includes("all") ? ["avatar", "accessories"] : storedTargets.filter(value => ["avatar","accessories"].includes(value))
    };
    if (key === "filter") effects[key].filter = { ...defaults.filter, ...(old.filter || {}) };
  }
  return effects;
}

function renderAvatarBackgroundWorkspace(content) {
  const prefs = profilePreferences;
  const background = { mode: "transparent", ...(prefs.background || {}) };
  const bgGroup = makeSettingsAccordion("Background", "Warna, gradient, gambar, GIF, atau video");
  bgGroup.details.id = "backgroundSettingsAccordion";
  const modeField = document.createElement("div");
  modeField.className = "setting-field";
  const modeLabel = document.createElement("label");
  modeLabel.textContent = "Background mode";
  const mode = document.createElement("select");
  mode.className = "select-input";
  mode.innerHTML = '<option value="transparent">Transparent</option><option value="solid">Solid color</option><option value="gradient">Gradient</option><option value="image">Image / GIF</option><option value="video">Video</option>';
  mode.value = background.mode;
  const palette = document.createElement("div");
  palette.className = "background-palette";
  const paletteItems = [];
  for (const [key, label, initial] of [["color","Solid",background.color || "#11151b"],["color1","Start",background.color1 || "#254c4a"],["color2","End",background.color2 || "#e2b48c"]]) {
    const item = document.createElement("label");
    item.className = "palette-swatch";
    const input = document.createElement("input");
    input.type = "color"; input.value = initial; input.title = label; input.setAttribute("aria-label", label);
    const caption = document.createElement("small"); caption.textContent = label;
    input.addEventListener("input", () => {
      background[key] = input.value;
      prefs.background = { ...background };
      drawPreview();
    });
    item.append(input, caption);
    palette.append(item);
    paletteItems.push(item);
  }
  const syncPalette = () => {
    palette.hidden = !["solid","gradient"].includes(mode.value);
    paletteItems[0].hidden = mode.value !== "solid";
    paletteItems[1].hidden = mode.value !== "gradient";
    paletteItems[2].hidden = mode.value !== "gradient";
  };
  mode.addEventListener("change", () => {
    background.mode = mode.value;
    prefs.background = { ...background };
    syncPalette();
    drawPreview();
  });
  modeField.append(modeLabel, mode);

  const mediaWrap = document.createElement("div");
  mediaWrap.className = "background-upload-row";
  const mediaInput = document.createElement("input");
  mediaInput.type = "file"; mediaInput.hidden = true;
  mediaInput.accept = "image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm";
  const mediaButton = document.createElement("button");
  mediaButton.type = "button";
  mediaButton.className = "background-upload-button";
  mediaButton.innerHTML = '<span class="upload-plus">+</span><span>Tambah background</span>';
  mediaButton.addEventListener("click", () => mediaInput.click());
  mediaInput.addEventListener("change", async () => {
    const file = mediaInput.files?.[0]; mediaInput.value = "";
    if (!file) return;
    if (!supabase || !currentUser) return showAppToast("Backend belum siap.", "error");
    const isVideo = file.type.startsWith("video/");
    const allowed = ["image/png","image/jpeg","image/webp","image/gif","video/mp4","video/webm"];
    const limit = isVideo ? 50 * 1024 * 1024 : 20 * 1024 * 1024;
    if (!allowed.includes(file.type) || file.size < 1 || file.size > limit) return showAppToast("Format atau ukuran background tidak didukung.", "error");
    const ext = { "image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif","video/mp4":"mp4","video/webm":"webm" }[file.type];
    const storagePath = `${currentUser.id}/background/${crypto.randomUUID()}.${ext}`;
    try {
      const { error } = await supabase.storage.from("vio-backgrounds").upload(storagePath, file, { upsert: false, contentType: file.type, cacheControl: "3600" });
      if (error) throw error;
      const saved = await api("record_background_asset", { storage_path: storagePath, mime_type: file.type, size_bytes: file.size });
      Object.assign(background, saved.background);
      prefs.background = { ...background };
      mode.value = background.mode;
      drawPreview();
      if (currentRoom) await loadRoomMembers();
      await broadcastMemberAssetsUpdated();
      showAppToast("Background berhasil diunggah");
      renderSettings("effects");
    } catch (error) {
      await supabase.storage.from("vio-backgrounds").remove([storagePath]).catch(() => {});
      showAppToast(`Upload background gagal: ${error.message}`, "error");
    }
  });
  const clearBackground = actionButton("Hapus background tersimpan", async () => {
    try {
      const result = await api("clear_background");
      Object.assign(background, result.background);
      prefs.background = { ...background };
      mode.value = "transparent";
      syncPalette();
      drawPreview();
      showAppToast("Background direset");
      if (currentRoom) await loadRoomMembers();
      await broadcastMemberAssetsUpdated();
    } catch (error) { showAppToast(`Gagal menghapus background: ${error.message}`, "error"); }
  });
  mediaWrap.append(mediaButton, mediaInput, clearBackground);
  bgGroup.body.append(modeField, palette, mediaWrap);
  syncPalette();
  bgGroup.body.append(actionButton("Simpan background", () => persistProfilePreferences("Background tersimpan"), true));
  content.append(bgGroup.details);
}
function renderVisualEffectWorkspace(content) {
  const prefs = profilePreferences;
  const makeup = makeSettingsAccordion("Makeup", "Pilih efek untuk membuka parameter");
  makeup.details.id = "makeupSettingsAccordion";
  const effects = buildEffectDefaults(prefs.effects || {});
  const global = document.createElement("label");
  global.className = "check-field";
  const globalToggle = document.createElement("input");
  globalToggle.type = "checkbox"; globalToggle.checked = !!effects.enabled;
  globalToggle.addEventListener("change", () => { effects.enabled = globalToggle.checked; prefs.effects = effects; drawPreview(); });
  global.append(globalToggle, document.createTextNode("Aktifkan Visual Effect +"));
  const accessorySwitch = document.createElement("label");
  accessorySwitch.className = "check-field";
  const accessoryToggle = document.createElement("input");
  accessoryToggle.type = "checkbox"; accessoryToggle.checked = effects.stickerEffectsEnabled;
  accessoryToggle.addEventListener("change", () => { effects.stickerEffectsEnabled = accessoryToggle.checked; prefs.effects = effects; drawPreview(); });
  accessorySwitch.append(accessoryToggle, document.createTextNode("Izinkan efek pada aksesori"));
  const effectDefinitions = [["filter","Filter warna"],["stroke","Stroke"],["shadow","Shadow"],["bloom","Emission / bloom"],["distort","Distorsi"],["eagle","Eagle eye"],["shake","Bergetar"]];
  const buttonGrid = document.createElement("div");
  buttonGrid.className = "makeup-button-grid";
  const parameterPanel = document.createElement("div");
  parameterPanel.className = "makeup-parameter-panel";
  const renderPanel = key => {
    parameterPanel.replaceChildren();
    if (!key) { parameterPanel.hidden = true; return; }
    parameterPanel.hidden = false;
    const effect = effects[key];
    const title = document.createElement("h3");
    title.textContent = effectDefinitions.find(item => item[0] === key)?.[1] || key;
    const active = document.createElement("label");
    active.className = "check-field";
    const enabled = document.createElement("input");
    enabled.type = "checkbox"; enabled.checked = !!effect.enabled;
    enabled.addEventListener("change", () => { effect.enabled = enabled.checked; prefs.effects = effects; drawPreview(); });
    active.append(enabled, document.createTextNode("Aktif"));
    parameterPanel.append(title, active);
    const addRange = (labelText, value, min, max, step, onChange) => {
      const field = document.createElement("label"); field.className = "setting-field";
      const label = document.createElement("span"); label.textContent = `${labelText}: ${value}`;
      const input = document.createElement("input"); input.type = "range"; input.min = String(min); input.max = String(max); input.step = String(step); input.value = String(value);
      input.addEventListener("input", () => { const next = Number(input.value); label.textContent = `${labelText}: ${next}`; onChange(next); prefs.effects = effects; drawPreview(); });
      field.append(label, input); parameterPanel.append(field);
    };
    const addCheck = (labelText, value, onChange) => {
      const field = document.createElement("label"); field.className = "check-field";
      const input = document.createElement("input"); input.type = "checkbox"; input.checked = !!value;
      input.addEventListener("change", () => { onChange(input.checked); prefs.effects = effects; drawPreview(); });
      field.append(input, document.createTextNode(labelText)); parameterPanel.append(field);
    };
    addRange("Intensitas", effect.intensity, 0, 100, 1, value => effect.intensity = value);
    if (["stroke","shadow","bloom"].includes(key)) {
      const colorRow = document.createElement("label"); colorRow.className = "setting-field";
      const caption = document.createElement("span"); caption.textContent = "Warna";
      const color = document.createElement("input"); color.type = "color"; color.value = effect.color || "#ffd7b8";
      color.addEventListener("input", () => { effect.color = color.value; prefs.effects = effects; drawPreview(); });
      colorRow.append(caption, color); parameterPanel.append(colorRow);
    }
    if (key === "stroke") {
      addRange("Ketebalan", effect.thickness || 8, 1, 24, 1, value => effect.thickness = value);
      addCheck("Mode invert", effect.invert, value => effect.invert = value);
    }
    if (key === "filter") {
      for (const [prop,label,min,max,step] of [["hue","Hue",-180,180,1],["saturation","Saturation",0,200,1],["brightness","Brightness",0,200,1],["contrast","Contrast",0,200,1],["invert","Invert",0,100,1],["grayscale","Grayscale",0,100,1],["sepia","Sepia",0,100,1]]) {
        addRange(label, effect.filter[prop], min, max, step, value => effect.filter[prop] = value);
      }
    }
    const stateWrap = document.createElement("div"); stateWrap.className = "makeup-chip-list";
    for (const [state,label] of [["idle","Idle"],["talking","Talking"],["blink","Blink"],["talking_blink","Talking + Blink"]]) {
      addCheck(label, effect.states.includes(state), checked => {
        effect.states = checked ? [...new Set([...effect.states,state])] : effect.states.filter(item => item !== state);
      });
    }
    parameterPanel.append(stateWrap);
    const targetWrap = document.createElement("div"); targetWrap.className = "makeup-chip-list";
    for (const [target,label] of [["avatar","Avatar"],["accessories","Aksesori"]]) {
      addCheck(label, effect.targets.includes(target), checked => {
        effect.targets = checked ? [...new Set([...effect.targets,target])] : effect.targets.filter(item => item !== target);
      });
    }
    parameterPanel.append(targetWrap);
  };
  for (const [key,label] of effectDefinitions) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "makeup-effect-button";
    button.textContent = label;
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => {
      const same = activeMakeupEffect === key;
      activeMakeupEffect = same ? null : key;
      for (const candidate of buttonGrid.children) {
        candidate.classList.toggle("active", candidate.dataset.effect === activeMakeupEffect);
        candidate.setAttribute("aria-pressed", String(candidate.dataset.effect === activeMakeupEffect));
      }
      renderPanel(activeMakeupEffect);
    });
    button.dataset.effect = key;
    buttonGrid.append(button);
  }
  const save = actionButton("Simpan Visual Effect +", async () => {
    prefs.effects = effects;
    try {
      await api("profile_save", { display_name: currentUser.display_name || currentUser.username, preferences: prefs });
      await broadcastMemberAssetsUpdated();
      showAppToast("Visual Effect + tersimpan");
    } catch (error) { showAppToast(`Gagal menyimpan efek: ${error.message}`, "error"); }
  }, true);
  makeup.body.append(global, accessorySwitch, buttonGrid, parameterPanel, save);
  content.append(makeup.details);
  renderAvatarBackgroundWorkspace(content);
}

function renderAboutWorkspace(content) {
  const intro = document.createElement("section"); intro.className = "about-section";
  const heading = document.createElement("h3"); heading.textContent = "Vio Studio";
  const description = document.createElement("p"); description.textContent = "Vio Studio adalah workspace PNGTuber modular untuk mengelola karakter, animasi reaktif mikrofon, tampilan visual, dan overlay live yang dapat digunakan melalui OBS atau aplikasi streaming berbasis Browser Source.";
  intro.append(heading, description);
  const audience = document.createElement("section"); audience.className = "about-section";
  const audienceTitle = document.createElement("h3"); audienceTitle.textContent = "Dibuat untuk";
  const audienceText = document.createElement("p"); audienceText.textContent = "Konten kreator livestream, PNGTuber/VTuber, serta kreator dan kolaborator yang membutuhkan avatar live dan shared stage.";
  audience.append(audienceTitle, audienceText);
  const links = document.createElement("section"); links.className = "about-section";
  const linksTitle = document.createElement("h3"); linksTitle.textContent = "Project links";
  const linkGrid = document.createElement("div"); linkGrid.className = "about-link-grid";
  for (const item of [["GitHub repository", "https://github.com/Tutuk-project/paipai-pngtuber-v2-preview", "Source code dan checkpoint proyek"], ["Live preview", "https://tutuk-project.github.io/paipai-pngtuber-v2-preview/", "Creator Studio versi preview"]]) {
    const link = document.createElement("a"); link.className = "about-link-card"; link.href = item[1]; link.target = "_blank"; link.rel = "noopener noreferrer";
    const name = document.createElement("strong"); name.textContent = item[0]; const note = document.createElement("small"); note.textContent = item[2];
    link.append(name, note); linkGrid.append(link);
  }
  links.append(linksTitle, linkGrid);
  const embeds = document.createElement("section"); embeds.className = "about-section";
  const embedsTitle = document.createElement("h3"); embedsTitle.textContent = "Embed links";
  const embedsText = document.createElement("p"); embedsText.className = "muted"; embedsText.textContent = "Belum ada embed link yang ditambahkan.";
  embeds.append(embedsTitle, embedsText);
  const contact = document.createElement("section"); contact.className = "about-section";
  const contactTitle = document.createElement("h3"); contactTitle.textContent = "Admin contact";
  const contactText = document.createElement("p"); contactText.className = "muted"; contactText.textContent = "Belum ditambahkan.";
  contact.append(contactTitle, contactText);

  // Keep the account display-name control that previously lived in Profile.
  const account = document.createElement("section"); account.className = "about-section";
  const accountTitle = document.createElement("h3"); accountTitle.textContent = "Account details";
  const username = settingField("Username", "aboutUsername", currentUser?.username || "", "Username akun dikelola Admin.");
  username.querySelector("input").readOnly = true;
  const displayName = settingField("Display name", "aboutDisplayName", currentUser?.display_name || currentUser?.username || "");
  const saveName = actionButton("Simpan display name", async () => {
    const nextName = $("aboutDisplayName")?.value.trim();
    if (!nextName) return showAppToast("Display name tidak boleh kosong.", "error");
    try {
      await api("profile_save", { display_name: nextName, preferences: profilePreferences });
      currentUser.display_name = nextName;
      renderNavigation();
      showAppToast("Display name berhasil disimpan");
    } catch (error) { showAppToast("Gagal menyimpan display name: " + error.message, "error"); }
  }, true);
  account.append(accountTitle, username, displayName, saveName);
  content.append(intro, audience, links, embeds, contact, account);
}
function renderSettings(menuId) {
  const content = $("settingsContent");
  content.replaceChildren();
  const meta = menus.find(item => item.id === menuId);
  $("settingsTitle").textContent = meta?.title || "Settings";

  if (menuId === "about") { renderAboutWorkspace(content); return; }

  if (menuId === "avatar") { renderAvatarWorkspace(content); return; }

  if (menuId === "accessories") { renderAccessoryWorkspace(content); return; }
  if (menuId === "audio") {
    const deviceWrap = document.createElement("div"); deviceWrap.className = "setting-field";
    const label = document.createElement("label"); label.htmlFor = "audioDevice"; label.textContent = "Microphone input";
    const select = document.createElement("select"); select.id = "audioDevice"; select.className = "select-input";
    select.innerHTML = '<option value="">System default</option>'; select.value = profilePreferences.deviceId || "";
    select.addEventListener("change", async () => {
      profilePreferences.deviceId = select.value;
      if (!currentRoom && audio) { const wasActive = micEnabled; try { if (wasActive) await audio.stop(); audio.setOptions({ deviceId: profilePreferences.deviceId }); if (wasActive) await audio.start(); }
        catch (error) { showAppToast("Tidak dapat mengganti mikrofon: " + error.message, "error"); } }
    });
    deviceWrap.append(label, select);
    const grid = document.createElement("div"); grid.className = "setting-grid";
    const sensitivityField = settingField("Sensitivity multiplier", "audioSensitivity", String(profilePreferences.sensitivity ?? 1), "Lower threshold = more sensitive.", "range");
    const sensitivityInput = sensitivityField.querySelector("input"); sensitivityInput.min = "0.5"; sensitivityInput.max = "2"; sensitivityInput.step = "0.05";
    sensitivityInput.addEventListener("input", () => { profilePreferences.sensitivity = Number(sensitivityInput.value); if (!currentRoom) { roomOverrides.sensitivity = profilePreferences.sensitivity; audio?.setOptions({ sensitivity: profilePreferences.sensitivity }); } });
    grid.append(sensitivityField);
    const boostField = settingField("Mic booster (dB)", "audioBoost", String(profilePreferences.boostDb ?? 6), "Digital gain is limited to +24 dB to reduce clipping.", "range");
    const boostInput = boostField.querySelector("input"); boostInput.min = "0"; boostInput.max = "24"; boostInput.step = "1";
    boostInput.addEventListener("input", () => { profilePreferences.boostDb = Number(boostInput.value); if (!currentRoom) { roomOverrides.boostDb = profilePreferences.boostDb; audio?.setOptions({ boostDb: profilePreferences.boostDb }); } });
    grid.append(boostField);
    const buttons = document.createElement("div"); buttons.className = "settings-actions";
    buttons.append(actionButton("Refresh devices", refreshAudioDevices), actionButton("Start microphone", startMicrophone, true), actionButton("Stop microphone", stopMicrophone));
    content.append(deviceWrap, grid, buttons, actionButton("Simpan pengaturan audio", saveAudioPreferences, true), Object.assign(document.createElement("p"), { className: "muted", textContent: "Audio diproses lokal. Hanya status idle/talking yang dikirim ke room, bukan suara mentah." }));
    refreshAudioDevices(); return;
  }

  if (menuId === "effects") {
    renderVisualEffectWorkspace(content);
    return;
  }

  if (menuId === "tester") {
    content.append(Object.assign(document.createElement("p"), { className: "muted", textContent: "Test Lab hanya tampil untuk role Tester dan Admin. Build eksperimen diberi feature flag dan tidak otomatis tersedia bagi User release." }));
    return;
  }
}

async function loadConfig() {
  try {
    const module = await import("./config.js");
    config = module.VIO_CONFIG;
    if (!config?.supabaseUrl || !config?.supabasePublishableKey || config.supabasePublishableKey.includes("REPLACE_ME")) throw new Error("Supabase config belum diisi.");
    const { createClient } = await import("https://esm.sh/@supabase/supabase-js@2");
    supabase = createClient(config.supabaseUrl, config.supabasePublishableKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
    setBadge("Supabase configured", true);
    return true;
  } catch (error) {
    setBadge("Backend belum dikonfigurasi");
    console.info("Vio Studio setup required:", error.message);
    showMessage("loginMessage", "Frontend v2.0 sudah disiapkan. Hubungkan config Supabase dan deploy Edge Function untuk mengaktifkan login.");
    return false;
  }
}

async function ensureAnonymousSession() {
  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  if (session) return session;
  const { data, error } = await supabase.auth.signInAnonymously();
  if (error) throw error;
  return data.session;
}

async function api(action, payload = {}) {
  if (!supabase) throw new Error("Supabase belum dikonfigurasi.");
  const { data, error } = await supabase.functions.invoke(config.edgeFunctionName || "vio-api", { body: { action, ...payload } });
  if (error) {
    let message = error.message || "Backend request failed.";
    // Supabase wraps non-2xx Edge Function responses. Preserve the backend's
    // machine-readable error code (notably DEVICE_NOT_PAIRED) for login UX.
    try {
      if (error.context instanceof Response) {
        const body = await error.context.clone().json();
        if (body?.error) message = body.error;
        if (body?.code) message = `[${body.code}] ${message}`;
      }
    } catch { /* Keep the SDK error message when no JSON response is available. */ }
    throw new Error(message);
  }
  if (!data?.ok) throw new Error(data?.error || "Backend request failed.");
  return data;
}

async function login(username, pairingCode) {
  await ensureAnonymousSession();
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error("Session Supabase tidak terbentuk.");

  // A returning paired device needs only the username. A new device needs a one-time
  // pairing code issued manually by Admin. The code is not a reusable password.
  let identity;
  let alreadyPairedToAnotherUser = false;
  try {
    identity = await api("me");
    if (identity.user?.username !== username) alreadyPairedToAnotherUser = true;
  } catch (error) {
    if (!String(error?.message || error).includes("DEVICE_NOT_PAIRED")) throw error;
    // Expected path for a fresh, not-yet-paired device.
  }
  if (alreadyPairedToAnotherUser) {
    throw new Error(`Perangkat ini masih terikat ke @${identity.user.username}. Minta Admin mereset perangkat akun lama sebelum memakai username lain.`);
  }
  if (!identity) {
    if (!pairingCode) {
      $("pairingWrap").hidden = false;
      throw new Error("Perangkat ini belum dipasangkan. Minta kode sekali pakai dari Admin.");
    }
    if (username.toLowerCase() === "paipai77") {
      identity = await api("bootstrap_admin", { username, bootstrap_token: pairingCode });
    } else {
      identity = await api("activate_device", { username, pairing_code: pairingCode });
    }
  }
  currentUser = identity.user;
  $("pairingInput").value = "";
  $("pairingWrap").hidden = true;
  // Load saved device and audio preferences before opening the microphone stream.
  // AudioEngine.setOptions cannot switch an already-open MediaStream device.
  await loadCurrentProfile();
  await startMicrophone({ silent: true });
  try {
    await refreshCharacterLibrary();
    await loadActiveCharacterAssets();
  } catch (assetError) { console.info("No saved character assets yet:", assetError.message); }
  $("footerSession").textContent = `Session: ${currentUser.username} · ${currentUser.role}`;
  const loginGate = $("loginGate");
  if (loginGate) loginGate.hidden = true;
  const mobileDock = $("mobileBottomNav");
  if (mobileDock) mobileDock.hidden = false;
  // selectMenu renders navigation once, after making the editor visible.
  selectMenu("about");
  await restoreSavedRoom();
}

async function loadCurrentProfile() {
  try {
    const result = await api("profile_get");
    currentUser = { ...currentUser, ...result.account };
    profilePreferences = { scale: 1, avatarScalePercent: 0, outputWidth: 500, outputHeight: 500, sensitivity: 1, boostDb: 6, deviceId: "", ...(result.profile?.preferences || {}) };
    avatarScalePercent = Math.max(-100, Math.min(100, Math.round(Number(profilePreferences.avatarScalePercent) || 0)));
    roomOverrides = { scale: profilePreferences.scale, x: 0, y: 0, sensitivity: profilePreferences.sensitivity, boostDb: profilePreferences.boostDb, deviceId: profilePreferences.deviceId || "" };
    if (audio) audio.setOptions({ sensitivity: roomOverrides.sensitivity, boostDb: roomOverrides.boostDb, deviceId: roomOverrides.deviceId });
  } catch (error) {
    console.warn("Profile could not be loaded yet:", error.message);
  }
}

async function persistProfilePreferences(successMessage) {
  try {
    await api("profile_save", { display_name: currentUser.display_name || currentUser.username, preferences: profilePreferences });
    avatarScalePercent = Math.max(-100, Math.min(100, Math.round(Number(profilePreferences.avatarScalePercent) || 0)));
    updateAvatarScaleWidget(); drawPreview();
    if (currentRoom) { await loadRoomMembers(); await broadcastMemberAssetsUpdated(); }
    showAppToast(successMessage);
  } catch (error) { showAppToast("Gagal menyimpan pengaturan: " + error.message, "error"); }
}
async function saveAudioPreferences() { return persistProfilePreferences("Pengaturan audio tersimpan"); }
async function saveAvatarPreferences() { return persistProfilePreferences("Pengaturan avatar tersimpan"); }

async function restoreSavedRoom() {
  const roomId = profilePreferences.lastRoomId;
  if (!roomId) return;
  try {
    const result = await api("reconnect_room", { room_id: roomId });
    if (result.room.purpose === "personal_overlay") {
      currentRoom = result.room;
      await subscribeRoom(result.room.id);
      await loadRoomMembers();
      await broadcastPlayerState(currentMicState);
    } else {
      await enterRoom(result.room);
    }
  } catch (error) {
    console.info("Saved room is no longer available:", error.message);
    delete profilePreferences.lastRoomId;
    try { await api("profile_save", { display_name: currentUser.display_name || currentUser.username, preferences: profilePreferences }); } catch {}
  }
}

async function logout() {
  if (roomChannel || currentRoom) await leaveRoom(false);
  await stopMicrophone();
  avatarRenderer?.stop();
  // Keep the device-bound anonymous Supabase session so this trusted device can
  // return with username only. Admin can revoke/reset it if the device is lost.
  currentUser = null;
  closeMobileMenu();
  const mobileDock = $("mobileBottomNav");
  if (mobileDock) mobileDock.hidden = true;
  showView("loginGate");
  $("loginGate").hidden = false;
  $("footerSession").textContent = "Device session retained · enter username to continue";
  showMessage("loginMessage", "Kamu sudah keluar dari Vio Studio. Sesi perangkat tetap tersimpan untuk login username berikutnya.", "info");
  renderNavigation();
}

async function refreshAudioDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === "audioinput");
    for (const id of ["audioDevice", "profileDevice", "roomDevice"]) {
      const select = $(id);
      if (!select) continue;
      const selected = select.value || (id === "profileDevice" ? profilePreferences.deviceId : id === "roomDevice" ? roomOverrides.deviceId : "");
      select.replaceChildren(new Option("System default", ""));
      devices.forEach((device, index) => select.add(new Option(device.label || `Microphone ${index + 1}`, device.deviceId)));
      select.value = selected || "";
    }
  } catch (error) {
    showMessage("loginMessage", `Tidak dapat membaca daftar mikrofon: ${error.message}`, "error");
  }
}

function updateMicToggleButtons() {
  const text = micEnabled ? "Mic ON" : "Mic OFF";
  for (const id of ["micToggleButton", "roomMicToggleButton"]) {
    const button = $(id);
    if (!button) continue;
    button.textContent = text;
    button.classList.toggle("is-mic-on", micEnabled);
    button.setAttribute("aria-pressed", String(micEnabled));
  }
}

function updateAvatarScaleWidget() {
  const value = $("avatarScaleValue");
  if (value) value.textContent = `${avatarScalePercent}%`;
  const minus = $("avatarScaleDecrease"), plus = $("avatarScaleIncrease");
  if (minus) minus.disabled = avatarScalePercent <= -100;
  if (plus) plus.disabled = avatarScalePercent >= 100;
}

let avatarScaleSaveTimer = 0;
function changeAvatarScale(delta) {
  avatarScalePercent = Math.max(-100, Math.min(100, avatarScalePercent + delta));
  profilePreferences.avatarScalePercent = avatarScalePercent;
  profilePreferences.scale = Math.max(0, 1 + avatarScalePercent / 100);
  roomOverrides.scale = profilePreferences.scale;
  updateAvatarScaleWidget();
  drawPreview();
  clearTimeout(avatarScaleSaveTimer);
  avatarScaleSaveTimer = setTimeout(async () => {
    if (!currentUser) return;
    try {
      await api("profile_save", { display_name: currentUser.display_name || currentUser.username, preferences: profilePreferences });
      if (currentRoom) {
        await api("set_room_override", { room_id: currentRoom.id, overrides: { scale: roomOverrides.scale } });
        await loadRoomMembers();
        await broadcastMemberAssetsUpdated();
      }
    } catch (error) {
      showAppToast(`Skala avatar gagal disimpan: ${error.message}`, "error");
    }
  }, 320);
}

function showToast(message, type = "success") {
  let toast = $("appToast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "appToast";
    toast.className = "app-toast";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    document.body.append(toast);
  }
  toast.textContent = message;
  toast.dataset.type = type;
  toast.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("is-visible"), 2600);
}

async function copyText(text) {
  if (!text) throw new Error("Link belum tersedia.");
  if (navigator.clipboard?.writeText && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  if (!copied) throw new Error("Browser tidak mengizinkan penyalinan otomatis.");
}

function syncOverlayGeneratorButtons(label, loading = false, mode = "generate") {
  const buttons = [$("obsLinkButton"), $("roomObsLink"), ...document.querySelectorAll("[data-overlay-generator]")].filter(Boolean);
  for (const button of buttons) {
    button.textContent = label;
    button.disabled = loading;
    button.classList.toggle("is-loading", loading);
    button.dataset.mode = mode;
  }
}

function createOverlayGeneratorButton() {
  const button = actionButton(generatedOverlayUrl ? "Salin Link" : "Generate OBS Link", () => generateOverlayLink(button), true);
  button.dataset.overlayGenerator = "true";
  button.dataset.mode = generatedOverlayUrl ? "copy" : "generate";
  return button;
}

async function startMicrophone(options = {}) {
  const silent = options.silent === true;
  try {
    if (!audio) {
      audio = new AudioEngine({ deviceId: roomOverrides.deviceId, sensitivity: roomOverrides.sensitivity, boostDb: roomOverrides.boostDb });
      audio.addEventListener("meter", event => {
        const { level } = event.detail;
        $("meterBar").style.width = `${Math.min(100, level * 400)}%`;
        $("meterValue").textContent = `${Math.round(level * 100)}%`;
      });
      audio.addEventListener("status", event => {
        const { status, error } = event.detail;
        micEnabled = status === "active" || status === "requesting" || status === "device-fallback";
        updateMicToggleButtons();
        $("micStateBadge").textContent = status === "active" ? "Mic active" : `Mic ${status}`;
        const roomBadge = $("roomMicStateBadge");
        if (roomBadge) {
          roomBadge.textContent = status === "active" ? "Mic active" : `Mic ${status}`;
          roomBadge.className = `status-pill ${status === "active" ? "status-live" : "status-neutral"}`;
        }
        if (error) console.warn("Mic status:", error);
      });
      audio.addEventListener("state", event => {
        currentMicState = event.detail.state;
        $("expressionState").textContent = currentMicState.toUpperCase();
        drawPreview();
        if (currentRoom) {
          const ownMember = roomMembers.find(member => member.user_id === currentUser.id);
          if (ownMember) ownMember.state = currentMicState;
          renderRoomParticipants();
        }
        if (roomChannel) broadcastPlayerState(currentMicState);
      });
    }
    const started = await audio.start();
    micEnabled = started === true;
    updateMicToggleButtons();
    $("micStateBadge").textContent = micEnabled ? "Mic active" : "Mic unavailable";
    if (micEnabled) await refreshAudioDevices();
    return micEnabled;
  } catch (error) {
    micEnabled = false;
    updateMicToggleButtons();
    $("micStateBadge").textContent = "Mic error";
    if (!silent) showToast(`Mic belum bisa aktif: ${error.message}`, "error");
    return false;
  }
}

async function stopMicrophone() {
  await audio?.stop();
  micEnabled = false;
  updateMicToggleButtons();
  $("micStateBadge").textContent = "Mic stopped";
  currentMicState = "idle";
  $("expressionState").textContent = "IDLE";
  drawPreview();
  if (roomChannel) await broadcastPlayerState("idle");
}

async function uploadCharacterAccessories(files) {
  if (!files?.length || !supabase || !currentUser) return;
  if (!activeCharacterId) await refreshCharacterLibrary();
  if (!activeCharacterId) throw new Error("Pilih atau buat avatar terlebih dahulu.");
  for (const file of [...files]) {
    if (!/^image\/(png|webp)$/.test(file.type) || file.size < 1 || file.size > 8 * 1024 * 1024) {
      showAppToast(`Aksesori ${file.name} dilewati. Gunakan PNG/WebP maksimal 8 MB.`, "error");
      continue;
    }
    let storagePath = "";
    let recorded = false;
    try {
      const ext = file.type === "image/webp" ? "webp" : "png";
      storagePath = `${currentUser.id}/characters/${activeCharacterId}/accessories/${crypto.randomUUID()}.${ext}`;
      const { error } = await supabase.storage.from("vio-studio-assets").upload(storagePath, file, { upsert: false, contentType: file.type, cacheControl: "3600" });
      if (error) throw error;
      const index = characterAccessories.length + 1;
      const recordResult = await api("record_accessory", { character_id: activeCharacterId, storage_path: storagePath, name: `Aksesori ${index}`, mime_type: file.type, size_bytes: file.size });
      recorded = true;
      if (recordResult.audit_warning) showAppToast("Aksesori tersimpan, tetapi audit log gagal ditulis.", "error");
    } catch (error) {
      if (storagePath && !recorded) {
        const { error: cleanupError } = await supabase.storage.from("vio-studio-assets").remove([storagePath]);
        if (cleanupError) console.warn("Failed accessory upload cleanup:", cleanupError);
      }
      showAppToast(`Upload aksesori ${file.name} gagal: ${error.message}`, "error");
    }
  }
  await loadActiveCharacterAssets();
  renderAccessorySettingsList();
  renderAccessoryQuickScales();
  if (currentRoom) await loadRoomMembers();
  await broadcastMemberAssetsUpdated();
}

function renderAccessorySettingsList() {
  const host = $("accessorySettingsList");
  if (!host) return;
  host.replaceChildren();
  if (!characterAccessories.length) {
    selectedAccessoryId = null;
    const empty = document.createElement("p");
    empty.className = "muted accessory-empty";
    empty.textContent = "Belum ada aksesori.";
    host.append(empty);
    return;
  }
  if (!characterAccessories.some(item => item.id === selectedAccessoryId)) selectedAccessoryId = characterAccessories[0].id;
  const selected = characterAccessories.find(item => item.id === selectedAccessoryId) || characterAccessories[0];
  const selector = document.createElement("div");
  selector.className = "setting-field accessory-selector";
  const label = document.createElement("label");
  label.htmlFor = "accessorySelect";
  label.textContent = "Pilih aksesori";
  const select = document.createElement("select");
  select.id = "accessorySelect";
  select.className = "select-input";
  characterAccessories.forEach((item, index) => {
    const option = document.createElement("option");
    option.value = item.id;
    option.textContent = item.name || `Aksesori ${index + 1}`;
    option.selected = item.id === selected.id;
    select.append(option);
  });
  select.addEventListener("change", () => { selectedAccessoryId = select.value; renderAccessorySettingsList(); });
  selector.append(label, select);

  const editor = document.createElement("div");
  editor.className = "accessory-editor";
  const preview = document.createElement("img");
  preview.className = "accessory-editor-preview";
  preview.src = selected.src || "";
  preview.alt = selected.name || "Pratinjau aksesori";
  const heading = document.createElement("div");
  heading.className = "accessory-editor-heading";
  const name = document.createElement("strong");
  name.textContent = selected.name || "Aksesori";
  const hint = document.createElement("small");
  hint.textContent = "Pilih stikernya, lalu geser langsung di preview karakter.";
  heading.append(name, hint);
  const top = document.createElement("div");
  top.className = "accessory-editor-top";
  top.append(preview, heading);
  const controls = document.createElement("div");
  controls.className = "accessory-editor-controls";

  const addRange = (key, title, min, max, step, initial, format, update) => {
    const field = document.createElement("label");
    field.className = "accessory-editor-control";
    const caption = document.createElement("span");
    caption.className = "accessory-editor-caption";
    const captionText = document.createElement("span");
    captionText.textContent = title;
    const value = document.createElement("strong");
    const read = () => Number(initial());
    value.textContent = format(read());
    caption.append(captionText, value);
    const input = document.createElement("input");
    input.type = "range"; input.min = String(min); input.max = String(max);
    input.step = String(step); input.value = String(read()); input.dataset.transform = key;
    const apply = immediate => {
      const next = Number(input.value);
      update(next); value.textContent = format(next); drawPreview();
      scheduleAccessorySave(selected, immediate ? 0 : 350);
    };
    input.addEventListener("input", () => apply(false));
    input.addEventListener("change", () => apply(true));
    field.append(caption, input); controls.append(field);
  };

  addRange("scale", "Scale", 25, 400, 5,
    () => Math.round((Number(selected.w || 0.18) / 0.18) * 100),
    value => `${value}%`,
    value => {
      const oldW = Math.max(0.01, Number(selected.w || 0.18));
      const oldH = Math.max(0.01, Number(selected.h || 0.18));
      const ratio = oldH / oldW;
      selected.w = Math.max(0.045, Math.min(0.72, 0.18 * value / 100));
      selected.h = Math.max(0.01, Math.min(2, selected.w * ratio));
    });
  addRange("rotation", "Rotation", -180, 180, 1,
    () => Math.round(Number(selected.rotation) || 0), value => `${value}°`,
    value => { selected.rotation = value; });
  addRange("x", "Position X", 0, 100, 1,
    () => Math.round(Number(selected.x ?? 0.5) * 100), value => `${value}%`,
    value => { selected.x = value / 100; });
  addRange("y", "Position Y", 0, 100, 1,
    () => Math.round(Number(selected.y ?? 0.5) * 100), value => `${value}%`,
    value => { selected.y = value / 100; });

  const remove = document.createElement("button");
  remove.type = "button"; remove.className = "button button-danger accessory-editor-remove";
  remove.textContent = "Hapus aksesori";
  remove.addEventListener("click", async () => {
    remove.disabled = true;
    try {
      const deletion = await api("delete_accessory", { accessory_id: selected.id });
      characterAccessories = characterAccessories.filter(entry => entry.id !== selected.id);
      selectedAccessoryId = characterAccessories[0]?.id || null;
      drawPreview(); renderAccessorySettingsList(); renderAccessoryQuickScales();
      if (deletion.cleanup_pending) showAppToast("File aksesori masih menunggu penghapusan Storage.", "error");
      if (currentRoom) await loadRoomMembers();
      await broadcastMemberAssetsUpdated();
    } catch (error) {
      remove.disabled = false;
      showAppToast(`Gagal menghapus aksesori: ${error.message}`, "error");
    }
  });
  editor.append(top, controls, remove);
  host.append(selector, editor);
}

function renderAccessoryQuickScales() {
  const host = $("accessoryScaleControls");
  if (!host) return;
  host.replaceChildren();
  host.hidden = true;
}

function scheduleAccessorySave(item, delay = 350) {
  const previous = accessorySaveTimers.get(item.id);
  if (previous) clearTimeout(previous);
  if (delay <= 0) {
    accessorySaveTimers.delete(item.id);
    saveAccessorySettings(item);
    return;
  }
  const timer = setTimeout(() => { accessorySaveTimers.delete(item.id); saveAccessorySettings(item); }, delay);
  accessorySaveTimers.set(item.id, timer);
}

async function saveAccessorySettings(item) {
  try {
    await api("update_accessory", {
      accessory_id: item.id, x: item.x, y: item.y, w: item.w, h: item.h, rotation: Number(item.rotation) || 0,
      mirror: !!item.mirror, follow_avatar: item.follow !== false, effects_enabled: item.effectsEnabled !== false
    });
    if (currentRoom) await loadRoomMembers();
    await broadcastMemberAssetsUpdated();
  } catch (error) { alert(`Pengaturan aksesori gagal disimpan: ${error.message}`); }
}

async function uploadCharacterAsset(state, file) {
  if (!file) return;
  if (!supabase || !currentUser) return showAppToast("Backend belum siap.", "error");
  if (!/^image\/(png|webp)$/.test(file.type)) return showAppToast("Gunakan PNG atau WebP.", "error");
  if (file.size < 1 || file.size > 8 * 1024 * 1024) return showAppToast("Ukuran maksimal file 8 MB.", "error");
  let uploadedPath = null;
  try {
    if (!activeCharacterId) await refreshCharacterLibrary();
    if (!activeCharacterId) {
      const created = await api("create_character_draft");
      activeCharacterId = created.character.id;
    }
    const ext = file.type === "image/webp" ? "webp" : "png";
    const storagePath = `${currentUser.id}/characters/${activeCharacterId}/${state}.${ext}`;
    const { error: uploadError } = await supabase.storage.from("vio-studio-assets").upload(storagePath, file, { upsert: true, contentType: file.type, cacheControl: "3600" });
    if (uploadError) throw uploadError;
    uploadedPath = storagePath;
    const { data: signed, error: signedError } = await supabase.storage.from("vio-studio-assets").createSignedUrl(storagePath, 3600);
    if (signedError) throw signedError;
    const recordResult = await api("record_asset", { character_id: activeCharacterId, storage_path: storagePath, expression: state, mime_type: file.type, size_bytes: file.size });
    uploadedPath = null;
    assetUrls[state] = signed.signedUrl;
    drawPreview();
    renderAccessoryQuickScales();
    if (currentRoom) await loadRoomMembers();
    await broadcastMemberAssetsUpdated();
    showAppToast(recordResult.audit_warning ? `${state.toUpperCase()} tersimpan, tetapi audit log gagal ditulis.` : `${state.replace("_"," ").toUpperCase()} berhasil diunggah`, recordResult.audit_warning ? "error" : "success");
  } catch (error) {
    if (uploadedPath) {
      const { error: cleanupError } = await supabase.storage.from("vio-studio-assets").remove([uploadedPath]);
      if (cleanupError) console.warn("Failed expression upload cleanup:", cleanupError);
    }
    showAppToast(`Upload gagal: ${error.message}`, "error");
  }
}

const previewImageCache = new Map();
let previewBlinkUntil = 0;
let nextPreviewBlinkAt = 0;
let previewBlinkTimer = 0;

function drawPreview() {
  const canvas = $("avatarCanvas");
  // Editor preview is deliberately fixed at 500x500 (1:1). OBS output
  // keeps the user's independent profile resolution and is sized in overlay.js.
  const previewWidth = 500;
  const previewHeight = 500;
  if (canvas.width !== previewWidth || canvas.height !== previewHeight) {
    canvas.width = previewWidth;
    canvas.height = previewHeight;
  }
  const stageFrame = canvas.closest(".stage-frame");
  if (stageFrame) { stageFrame.style.aspectRatio = "1 / 1"; stageFrame.style.height = "auto"; }
  updateAvatarScaleWidget();
  if (!avatarRenderer) avatarRenderer = new AvatarRenderer(canvas);
  avatarRenderer.start();
  avatarRenderer.setAssets(assetUrls);
  avatarRenderer.setState(currentMicState);
  avatarRenderer.setPreferences(profilePreferences);
  const background = profilePreferences.background || {};
  avatarRenderer.setBackgroundImage(background.mode === "image" ? background.src : null);
  avatarRenderer.setBackgroundVideo(background.mode === "video" ? background.src : null);
  avatarRenderer.setAccessories(characterAccessories);
  bindAccessoryCanvasDrag(canvas);
  const hasAvatar = !!(assetUrls.idle || assetUrls.talking || assetUrls.blink || assetUrls.talking_blink);
  $("emptyAvatar").hidden = hasAvatar;
}

function accessoryCanvasPoint(event, canvas) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) * canvas.width / Math.max(1, rect.width),
    y: (event.clientY - rect.top) * canvas.height / Math.max(1, rect.height)
  };
}

function accessoryScreenBounds(item, canvas) {
  const W = canvas.width, H = canvas.height;
  const localX = (Number(item.x ?? 0.5) - 0.5) * W;
  const localY = (Number(item.y ?? 0.5) - 0.5) * H;
  const follows = item.follow !== false;
  const motion = avatarRenderer?.avatarMotion || { centerX: W / 2, centerY: H / 2, rotation: 0, scaleX: 1, scaleY: 1 };
  const avatarAngle = follows ? Number(motion.rotation) || 0 : 0;
  const stickerAngle = (Number(item.rotation) || 0) * Math.PI / 180;
  const cosA = Math.cos(avatarAngle), sinA = Math.sin(avatarAngle);
  const cosS = Math.cos(stickerAngle), sinS = Math.sin(stickerAngle);
  const scaleX = follows ? Number(motion.scaleX) || 1 : 1;
  const scaleY = follows ? Number(motion.scaleY) || 1 : 1;
  const a = cosA * scaleX * cosS - sinA * scaleY * sinS;
  const b = sinA * scaleX * cosS + cosA * scaleY * sinS;
  const c = -cosA * scaleX * sinS - sinA * scaleY * cosS;
  const d = -sinA * scaleX * sinS + cosA * scaleY * cosS;
  const x = follows ? motion.centerX + cosA * scaleX * localX - sinA * scaleY * localY : W / 2 + localX;
  const y = follows ? motion.centerY + sinA * scaleX * localX + cosA * scaleY * localY : H / 2 + localY;
  const width = Math.max(1, Number(item.w || 0.18) * W);
  const height = Math.max(1, Number(item.h || 0.18) * H);
  return { x, y, halfWidth: Math.abs(a) * width / 2 + Math.abs(c) * height / 2,
    halfHeight: Math.abs(b) * width / 2 + Math.abs(d) * height / 2, motion: { ...motion }, follows };
}

function bindAccessoryCanvasDrag(canvas) {
  if (canvas.dataset.accessoryDragBound === "1") return;
  canvas.dataset.accessoryDragBound = "1";
  canvas.style.touchAction = "none";
  canvas.style.cursor = "grab";
  canvas.addEventListener("pointerdown", event => {
    if (!characterAccessories.length || (event.pointerType === "mouse" && event.button !== 0)) return;
    const point = accessoryCanvasPoint(event, canvas);
    let selected = null;
    for (const item of [...characterAccessories].reverse()) {
      const bounds = accessoryScreenBounds(item, canvas);
      if (Math.abs(point.x - bounds.x) <= bounds.halfWidth + 8 && Math.abs(point.y - bounds.y) <= bounds.halfHeight + 8) {
        selected = { item, bounds }; break;
      }
    }
    if (!selected) return;
    event.preventDefault();
    selectedAccessoryId = selected.item.id;
    accessoryDragState = { pointerId: event.pointerId, item: selected.item, startX: point.x, startY: point.y,
      itemX: Number(selected.item.x ?? 0.5), itemY: Number(selected.item.y ?? 0.5),
      motion: selected.bounds.motion, follows: selected.bounds.follows };
    try { canvas.setPointerCapture(event.pointerId); } catch {}
    canvas.style.cursor = "grabbing";
    renderAccessorySettingsList();
  });
  canvas.addEventListener("pointermove", event => {
    if (!accessoryDragState || accessoryDragState.pointerId !== event.pointerId) return;
    const point = accessoryCanvasPoint(event, canvas);
    const dx = point.x - accessoryDragState.startX, dy = point.y - accessoryDragState.startY;
    let localDx = dx, localDy = dy;
    if (accessoryDragState.follows) {
      const motion = accessoryDragState.motion;
      const cos = Math.cos(Number(motion.rotation) || 0), sin = Math.sin(Number(motion.rotation) || 0);
      const rotatedX = cos * dx + sin * dy, rotatedY = -sin * dx + cos * dy;
      const sx = Math.abs(Number(motion.scaleX) || 1) < 0.0001 ? 1 : Number(motion.scaleX) || 1;
      const sy = Math.abs(Number(motion.scaleY) || 1) < 0.0001 ? 1 : Number(motion.scaleY) || 1;
      localDx = rotatedX / sx; localDy = rotatedY / sy;
    }
    accessoryDragState.item.x = Math.max(0, Math.min(1, accessoryDragState.itemX + localDx / canvas.width));
    accessoryDragState.item.y = Math.max(0, Math.min(1, accessoryDragState.itemY + localDy / canvas.height));
    drawPreview();
  });
  const finishDrag = async event => {
    if (!accessoryDragState || accessoryDragState.pointerId !== event.pointerId) return;
    const item = accessoryDragState.item;
    accessoryDragState = null; canvas.style.cursor = "grab";
    try { if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId); } catch {}
    await saveAccessorySettings(item);
    renderAccessorySettingsList();
  };
  canvas.addEventListener("pointerup", finishDrag);
  canvas.addEventListener("pointercancel", finishDrag);
  canvas.addEventListener("lostpointercapture", event => { if (accessoryDragState?.pointerId === event.pointerId) finishDrag(event); });
}

function openRoomChooser() {
  const side = $("sidebar");
  side?.classList.add("is-collapsed");
  const sideButton = $("sidebarToggle");
  if (sideButton) { sideButton.textContent = "›"; sideButton.title = "Expand sidebar"; }
  activeMenu = "collaboration";
  renderNavigation();
  // A personal_overlay room is only the Solo OBS transport room. It must
  // never bypass the Host/Join chooser for GO Collaboration.
  if (currentRoom && currentRoom.purpose !== "personal_overlay") {
    $("app").classList.add("in-room");
    showView("collaborationView");
    $("pageTitle").textContent = "GO Collaboration";
    $("roomCodeLabel").textContent = currentRoom.room_code || "----";
    return;
  }
  const dialog = $("roomDialog");
  $("roomDialogTitle").textContent = "GO Collaboration";
  const body = $("roomDialogBody");
  const soloNotice = currentRoom?.purpose === "personal_overlay"
    ? "<p class=\"muted\">Memilih Host atau Join akan menutup sesi Solo OBS aktif pada perangkat ini.</p>"
    : "";
  body.innerHTML = `<div class="setting-grid"><button id="hostRoomChoice" class="button button-primary" type="button">＋ HOST</button><button id="joinRoomChoice" class="button" type="button">↳ JOIN</button></div><p class="muted">Host menentukan kapasitas 1–4 orang, termasuk host. Setiap peserta membawa karakter dan preferensi profilnya sendiri.</p>${soloNotice}`;
  $("roomDialogSubmit").hidden = true;
  body.querySelector("#hostRoomChoice").addEventListener("click", showHostForm);
  body.querySelector("#joinRoomChoice").addEventListener("click", showJoinForm);
  dialog.showModal();
}

function showHostForm() {
  const body = $("roomDialogBody");
  $("roomDialogTitle").textContent = "Create room";
  body.innerHTML = `<div class="setting-field"><label for="roomCapacity">Room capacity</label><select id="roomCapacity" class="select-input"><option value="1">1 player</option><option value="2" selected>2 players</option><option value="3">3 players</option><option value="4">4 players</option></select></div><p class="muted">Room code empat angka akan dibuat server setelah room berhasil dibuat.</p>`;
  $("roomDialogSubmit").hidden = false;
  $("roomDialogSubmit").onclick = async () => {
    try {
      if (currentRoom) await leaveRoom(false);
      const result = await api("create_room", { capacity: Number($("roomCapacity").value) });
      $("roomDialog").close();
      await enterRoom(result.room);
    } catch (error) { alert(`Room gagal dibuat: ${error.message}`); }
  };
}

function showJoinForm() {
  const body = $("roomDialogBody");
  $("roomDialogTitle").textContent = "Join room";
  body.innerHTML = `<div class="setting-field"><label for="joinCode">4-digit room code</label><input id="joinCode" class="text-input" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="0000"></div>`;
  $("roomDialogSubmit").hidden = false;
  $("roomDialogSubmit").onclick = async () => {
    try {
      if (currentRoom) await leaveRoom(false);
      const code = $("joinCode").value.trim();
      if (!/^\d{4}$/.test(code)) throw new Error("Kode room harus tepat empat angka.");
      const result = await api("join_room", { room_code: code });
      $("roomDialog").close();
      await enterRoom(result.room);
    } catch (error) { alert(`Tidak bisa bergabung: ${error.message}`); }
  };
}

async function enterRoom(room) {
  currentRoom = room;
  profilePreferences.lastRoomId = room.id;
  api("profile_save", { display_name: currentUser.display_name || currentUser.username, preferences: profilePreferences }).catch(error => console.warn("Room restore pointer could not be saved:", error.message));
  $("sidebar")?.classList.add("is-collapsed");
  if ($("sidebarToggle")) { $("sidebarToggle").textContent = "›"; $("sidebarToggle").title = "Expand sidebar"; }
  $("app").classList.add("in-room");
  showView("collaborationView");
  $("pageTitle").textContent = "GO Collaboration";
  $("roomCodeLabel").textContent = room.room_code;
  $("participantCount").textContent = "Loading participants…";
  renderRoomControls();
  try {
    await subscribeRoom(room.id);
    await loadRoomMembers();
    await broadcastPlayerState(currentMicState);
  } catch (error) {
    console.error("Room initialization failed:", error);
    $("participantCount").textContent = "Room sync failed";
    const notice = $("roomStageNotice");
    if (notice) { notice.textContent = `Room gagal disinkronkan: ${error.message}`; notice.hidden = false; notice.classList.add("is-error"); }
    showToast(`Kolaborasi gagal disinkronkan: ${error.message}`, "error");
  }
}

function createRoomControlGroup(title, description = "") {
  const group = document.createElement("section");
  group.className = "room-control-group";
  const header = document.createElement("div");
  header.className = "room-control-heading";
  const heading = document.createElement("h3");
  heading.textContent = title;
  header.append(heading);
  if (description) {
    const hint = document.createElement("p");
    hint.textContent = description;
    header.append(hint);
  }
  group.append(header);
  const fields = document.createElement("div");
  fields.className = "room-control-fields";
  group.append(fields);
  return { group, fields };
}

function renderRoomControls(options = {}) {
  const panel = $("roomControls");
  if (!panel) return;
  panel.replaceChildren();

  const layoutGroup = createRoomControlGroup("Avatar layout", "Atur skala dan posisi avatar hanya untuk room aktif.");
  const audioGroup = createRoomControlGroup("Audio input", "Atur sumber mikrofon dan sensitivitas deteksi suara.");
  const centerField = document.createElement("label"); centerField.className = "check-field";
  const centerToggle = document.createElement("input"); centerToggle.type = "checkbox"; centerToggle.id = "roomCenterGuide"; centerToggle.checked = roomOverrides.showCenterGuide === true;
  const centerText = document.createElement("span"); centerText.textContent = "Tampilkan karakter patokan di tengah frame";
  centerToggle.addEventListener("change", async () => {
    roomOverrides.showCenterGuide = centerToggle.checked;
    roomMembers = mergeRoomMemberOverrides(roomMembers, currentUser?.id, currentUser?.id, { showCenterGuide: roomOverrides.showCenterGuide });
    renderRoomParticipants();
    try { await api("set_room_override", { room_id: currentRoom.id, overrides: { showCenterGuide: roomOverrides.showCenterGuide } }); await broadcastPlayerLayout(); }
    catch (error) { showToast("Center guide gagal disimpan: " + error.message, "error"); }
  });
  centerField.append(centerToggle, centerText); layoutGroup.fields.append(centerField);
  const gridField = document.createElement("label");
  gridField.className = "check-field";
  const gridToggle = document.createElement("input");
  gridToggle.type = "checkbox";
  gridToggle.id = "roomCompositionGrid";
  gridToggle.checked = roomOverrides.showGrid === true;
  const gridText = document.createElement("span");
  gridText.textContent = "Tampilkan grid komposisi 3×3 di preview dan OBS";
  gridToggle.addEventListener("change", async () => {
    roomOverrides.showGrid = gridToggle.checked;
    roomMembers = mergeRoomMemberOverrides(roomMembers, currentUser?.id, currentUser?.id, { showGrid: roomOverrides.showGrid });
    renderRoomParticipants();
    try {
      await api("set_room_override", { room_id: currentRoom.id, overrides: { showGrid: roomOverrides.showGrid } });
      await broadcastPlayerLayout();
    } catch (error) {
      showToast(`Grid gagal disimpan: ${error.message}`, "error");
      gridToggle.checked = !gridToggle.checked;
      roomOverrides.showGrid = gridToggle.checked;
    }
  });
  gridField.append(gridToggle, gridText);
  layoutGroup.fields.append(gridField);

  const deviceField = document.createElement("div");
  deviceField.className = "room-control-field room-device-field";
  const deviceLabel = document.createElement("label");
  deviceLabel.htmlFor = "roomDevice";
  deviceLabel.textContent = "Microphone input";
  const deviceSelect = document.createElement("select");
  deviceSelect.id = "roomDevice";
  deviceSelect.className = "select-input";
  deviceSelect.append(new Option("System default", ""));
  deviceSelect.value = roomOverrides.deviceId || "";
  deviceSelect.addEventListener("change", async () => {
    roomOverrides.deviceId = deviceSelect.value;
    try {
      if (audio) { await audio.stop(); audio.setOptions({ deviceId: roomOverrides.deviceId }); await audio.start(); }
      await api("set_room_override", { room_id: currentRoom.id, overrides: { deviceId: roomOverrides.deviceId } });
    } catch (error) {
      showToast(`Mikrofon room gagal diperbarui: ${error.message}`, "error");
    }
  });
  deviceField.append(deviceLabel, deviceSelect);
  audioGroup.fields.append(deviceField);

  const definitions = [
    { key: "scale", label: "Avatar scale", min: 0, max: 2, step: 0.05, value: roomOverrides.scale ?? 1, group: layoutGroup.fields, format: value => `${value.toFixed(2)}×` },
    { key: "x", label: "Horizontal position", min: -100, max: 100, step: 1, value: roomOverrides.x ?? 0, group: layoutGroup.fields, format: value => `${Math.round(value)}` },
    { key: "y", label: "Vertical position", min: -100, max: 100, step: 1, value: roomOverrides.y ?? 0, group: layoutGroup.fields, format: value => `${Math.round(value)}` },
    { key: "sensitivity", label: "Mic sensitivity", min: 0.5, max: 2, step: 0.05, value: roomOverrides.sensitivity ?? 1, group: audioGroup.fields, format: value => `${value.toFixed(2)}×` },
    { key: "boostDb", label: "Mic booster", min: 0, max: 24, step: 1, value: roomOverrides.boostDb ?? 6, group: audioGroup.fields, format: value => `${Math.round(value)} dB` }
  ];

  for (const item of definitions) {
    const field = document.createElement("div");
    field.className = "room-control-field";
    const labelRow = document.createElement("div");
    labelRow.className = "room-control-label-row";
    const label = document.createElement("label");
    const inputId = `roomOverride_${item.key}`;
    label.htmlFor = inputId;
    label.textContent = item.label;
    const output = document.createElement("output");
    output.className = "room-control-value";
    output.textContent = item.format(Number(item.value));
    output.htmlFor = inputId;

    const range = document.createElement("input");
    range.id = inputId;
    range.type = "range";
    range.className = "range-input";
    range.min = String(item.min);
    range.max = String(item.max);
    range.step = String(item.step);
    range.value = String(Math.max(item.min, Math.min(item.max, Number(item.value) || 0)));
    range.addEventListener("input", () => {
      const value = Number(range.value);
      roomOverrides[item.key] = value;
      roomMembers = mergeRoomMemberOverrides(roomMembers, currentUser?.id, currentUser?.id, { [item.key]: value });
      output.textContent = item.format(value);
      if (item.key === "sensitivity" || item.key === "boostDb") audio?.setOptions({ [item.key]: value });
      const isLayoutControl = ["scale", "x", "y"].includes(item.key);
      if (isLayoutControl) {
        renderRoomParticipants();
        schedulePlayerLayoutBroadcast();
        scheduleRoomLayoutPersistence();
      }
    });
    const isLayoutControl = ["scale", "x", "y"].includes(item.key);
    const flushLayout = () => {
      if (isLayoutControl) persistRoomLayout().catch(error => console.warn("Room layout save failed:", error));
    };
    if (isLayoutControl) {
      range.addEventListener("pointerup", flushLayout);
      range.addEventListener("touchend", flushLayout, { passive: true });
      range.addEventListener("keyup", flushLayout);
    }
    range.addEventListener("change", async () => {
      const value = Number(range.value);
      try {
        if (isLayoutControl) await persistRoomLayout();
        else await api("set_room_override", { room_id: currentRoom.id, overrides: { [item.key]: value } });
        const ownMember = roomMembers.find(member => member.user_id === currentUser.id);
        if (ownMember) ownMember.overrides = { ...(ownMember.overrides || {}), [item.key]: value };
      } catch (error) {
        if (!isLayoutControl) showToast(`${item.label} gagal disimpan: ${error.message}`, "error");
      }
    });
    labelRow.append(label, output);
    field.append(labelRow, range);
    item.group.append(field);
  }

  const layoutReset = document.createElement("button");
  layoutReset.type = "button";
  layoutReset.className = "button button-quiet room-reset-button";
  layoutReset.textContent = "Reset avatar layout";
  layoutReset.addEventListener("click", async () => {
    roomOverrides.scale = 1; roomOverrides.x = 0; roomOverrides.y = 0;
    const ownMember = roomMembers.find(member => member.user_id === currentUser.id);
    if (ownMember) ownMember.overrides = { ...(ownMember.overrides || {}), scale: 1, x: 0, y: 0 };
    renderRoomControls();
    renderRoomParticipants();
    try {
      await persistRoomLayout();
    } catch (error) {
      showToast(`Layout gagal direset: ${error.message}`, "error");
    }
  });
  layoutGroup.group.append(layoutReset);
  const controlsLayout = document.createElement("div");
  controlsLayout.className = "room-controls-layout";
  controlsLayout.append(layoutGroup.group, audioGroup.group);
  const note = document.createElement("p");
  note.className = "room-controls-note";
  note.textContent = "Perubahan ini hanya berlaku di room aktif dan tidak menimpa pengaturan profil.";
  panel.append(controlsLayout, note);
  if (options.refreshDevices !== false) refreshAudioDevices();
}

async function subscribeRoom(roomId) {
  if (!supabase) return;
  roomChannel = supabase.channel(`room:${roomId}`, { config: { private: true, presence: { key: currentUser.id } } })
    .on("broadcast", { event: "player-state" }, ({ payload }) => {
      if (!payload?.user_id || !["idle", "talking"].includes(payload.state)) return;
      const seq = Number(payload.seq) || 0;
      if (seq && seq <= (remotePlayerSequences.get(payload.user_id) || 0)) return;
      if (seq) remotePlayerSequences.set(payload.user_id, seq);
      remotePlayerStates.set(payload.user_id, payload.state);
      const member = roomMembers.find(item => item.user_id === payload.user_id);
      if (member) member.state = payload.state;
      renderRoomParticipants();
    })
    .on("broadcast", { event: "player-layout" }, ({ payload }) => {
      if (!payload?.user_id) return;
      // Broadcast data is an invalidation hint, never authoritative layout data.
      loadRoomMembers().catch(console.warn);
    })
    .on("broadcast", { event: "member-assets-updated" }, ({ payload }) => {
      if (!payload?.user_id || payload.user_id === currentUser.id) return;
      loadRoomMembers().catch(console.warn);
    })
    .on("presence", { event: "sync" }, () => {
      const state = roomChannel.presenceState();
      const presentIds = new Set(Object.keys(state));
      $("participantCount").textContent = `${presentIds.size} / ${currentRoom.capacity} connected`;
      // A missed presence heartbeat changes the member to idle, never removes
      // the DB-backed room membership or its renderer identity.
      for (const member of roomMembers) {
        if (!presentIds.has(member.user_id)) {
          remotePlayerStates.set(member.user_id, "idle");
          member.state = "idle";
        }
      }
      // Existing participants must refresh profile assets when a new user joins/leaves.
      loadRoomMembers();
    });
  await supabase.realtime.setAuth();
  await new Promise((resolve, reject) => roomChannel.subscribe(status => {
    if (status === "SUBSCRIBED") {
      roomChannel.track({ user_id: currentUser.id, username: currentUser.username, state: currentMicState });
      resolve();
    } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") reject(new Error(`Realtime status: ${status}`));
  }));
}

function stopPlayerHeartbeat() {
  if (playerHeartbeatTimer) clearInterval(playerHeartbeatTimer);
  playerHeartbeatTimer = 0;
  lastHeartbeatDbWriteAt = 0;
}

function startPlayerHeartbeat() {
  if (playerHeartbeatTimer) return;
  const heartbeatRoomId = currentRoom?.id;
  playerHeartbeatTimer = setInterval(() => {
    if (!roomChannel || !currentRoom || currentRoom.id !== heartbeatRoomId || currentMicState !== "talking") {
      stopPlayerHeartbeat();
      return;
    }
    const at = Date.now();
    const payload = { user_id: currentUser.id, state: "talking", seq: ++playerSequence, at, heartbeat: true };
    roomChannel.send({ type: "broadcast", event: "player-state", payload })
      .then(result => { if (result !== "ok") console.warn("Talking heartbeat was not acknowledged:", result); })
      .catch(error => console.warn("Talking heartbeat failed:", error));
    // Keep the database fallback fresh without writing on every animation frame.
    if (at - lastHeartbeatDbWriteAt >= 1200) {
      lastHeartbeatDbWriteAt = at;
      const write = playerStateWriteChain.catch(() => {}).then(() =>
        api("set_room_state", { room_id: heartbeatRoomId, state: "talking" })
      );
      playerStateWriteChain = write;
      write.catch(error => console.warn("Talking heartbeat persistence failed:", error));
    }
  }, 600);
}

async function broadcastPlayerState(state) {
  if (!roomChannel || !currentRoom) return;
  if (state === "talking") startPlayerHeartbeat();
  else stopPlayerHeartbeat();
  const payload = { user_id: currentUser.id, state, seq: ++playerSequence, at: Date.now() };
  // Broadcast immediately for low latency. Persist in invocation order so an older
  // idle write can never finish after a newer talking write.
  const realtimeWrite = roomChannel.send({ type: "broadcast", event: "player-state", payload });
  const databaseWrite = playerStateWriteChain.catch(() => {}).then(() =>
    api("set_room_state", { room_id: currentRoom.id, state })
  );
  playerStateWriteChain = databaseWrite;
  const results = await Promise.allSettled([realtimeWrite, databaseWrite]);
  for (const result of results) {
    if (result.status === "rejected") console.warn("Room state sync partially failed:", result.reason);
  }
}

async function broadcastPlayerLayout() {
  if (!roomChannel || !currentRoom) return;
  const payload = { user_id: currentUser.id, seq: ++layoutSequence, at: Date.now() };
  const startedAt = Date.now();
  try {
    const result = await roomChannel.send({ type: "broadcast", event: "player-layout", payload });
    console.info("[CollabLayout] broadcast result", {
      status: result, member_id: payload.user_id, seq: payload.seq,
      event: "database-snapshot-invalidation",
      elapsed_ms: Date.now() - startedAt
    });
    if (result !== "ok") console.warn("[CollabLayout] broadcast did not return ok", result, payload);
    return result;
  } catch (error) {
    console.error("[CollabLayout] broadcast error", {
      member_id: payload.user_id, seq: payload.seq, error
    });
    throw error;
  }
}

function roomLayoutSnapshot() {
  return { scale: Number(roomOverrides.scale ?? 1), x: Number(roomOverrides.x ?? 0), y: Number(roomOverrides.y ?? 0) };
}
function roomLayoutSignature(snapshot = roomLayoutSnapshot()) { return JSON.stringify(snapshot); }

async function persistRoomLayout() {
  if (roomLayoutSaveTimer) { clearTimeout(roomLayoutSaveTimer); roomLayoutSaveTimer = 0; }
  if (!currentRoom) return;
  if (roomLayoutSaveInFlight) await roomLayoutSaveInFlight.catch(() => {});
  const snapshot = roomLayoutSnapshot();
  const signature = roomLayoutSignature(snapshot);
  if (signature === lastPersistedRoomLayoutSignature) {
    await broadcastPlayerLayout();
    return;
  }
  const task = api("set_room_override", { room_id: currentRoom.id, overrides: snapshot });
  roomLayoutSaveInFlight = task;
  const startedAt = Date.now();
  try {
    const result = await task;
    console.info("[CollabLayout] DB write result", {
      ok: result?.ok === true,
      room_id: currentRoom.id,
      member_id: currentUser?.id,
      overrides: snapshot,
      returned_rows: result?.override ? [result.override] : [],
      updated_at: result?.override?.updated_at || null,
      elapsed_ms: Date.now() - startedAt
    });
    if (!result?.override) console.warn("[CollabLayout] DB write returned no override row", result);
    lastPersistedRoomLayoutSignature = signature;
    roomMembers = mergeRoomMemberOverrides(roomMembers, currentUser?.id, currentUser?.id, result.override?.overrides || snapshot);
    renderRoomParticipants();
    await broadcastPlayerLayout();
  } catch (error) {
    console.error("[CollabLayout] DB write failed", {
      room_id: currentRoom?.id, member_id: currentUser?.id, overrides: snapshot, error
    });
    throw error;
  } finally {
    if (roomLayoutSaveInFlight === task) roomLayoutSaveInFlight = null;
  }
}

function scheduleRoomLayoutPersistence(delay = 400) {
  if (!currentRoom) return;
  if (roomLayoutSaveTimer) clearTimeout(roomLayoutSaveTimer);
  roomLayoutSaveTimer = window.setTimeout(() => {
    roomLayoutSaveTimer = 0;
    persistRoomLayout().catch(error => {
      showToast("Layout Collaboration gagal disimpan: " + error.message, "error");
      console.warn("Room layout persistence failed:", error);
    });
  }, delay);
}

let layoutBroadcastTimer = 0;
function schedulePlayerLayoutBroadcast() {
  if (!roomChannel || !currentRoom || layoutBroadcastTimer) return;
  layoutBroadcastTimer = window.setTimeout(() => {
    layoutBroadcastTimer = 0;
    broadcastPlayerLayout().catch(error => console.warn("Live layout broadcast failed:", error));
  }, 70);
}

async function broadcastMemberAssetsUpdated() {
  if (!roomChannel || !currentRoom) return;
  await roomChannel.send({ type: "broadcast", event: "member-assets-updated", payload: { user_id: currentUser.id, at: Date.now() } });
}

async function loadRoomMembers() {
  try {
    const result = await api("room_members", { room_id: currentRoom.id });
    roomMembers = sortRoomMembers(result.members || []);
    const ownMember = roomMembers.find(member => member.user_id === currentUser.id);
    // Room controls are a room-scoped layer over the saved profile defaults.
    // Always rebuild this state: retaining the previous room's local overrides
    // makes sliders disagree with the values actually rendered by participants.
    const profileRoomDefaults = {
      scale: Number(profilePreferences.scale ?? 1),
      x: 0,
      y: 0,
      sensitivity: Number(profilePreferences.sensitivity ?? 1),
      boostDb: Number(profilePreferences.boostDb ?? 6),
      deviceId: String(profilePreferences.deviceId || ""),
      showGrid: false,
      showCenterGuide: false
    };
    roomOverrides = { ...profileRoomDefaults, ...(ownMember?.overrides || {}) };
    lastPersistedRoomLayoutSignature = JSON.stringify({ scale: Number(roomOverrides.scale ?? 1), x: Number(roomOverrides.x ?? 0), y: Number(roomOverrides.y ?? 0) });
    if (roomLayoutSaveTimer) { clearTimeout(roomLayoutSaveTimer); roomLayoutSaveTimer = 0; }
    if (audio) {
      const nextDeviceId = String(roomOverrides.deviceId || "");
      const currentDeviceId = String(audio.options?.deviceId || "");
      const wasMicActive = micEnabled;
      if (currentDeviceId !== nextDeviceId && wasMicActive) await audio.stop();
      audio.setOptions({
        deviceId: nextDeviceId,
        sensitivity: roomOverrides.sensitivity,
        boostDb: roomOverrides.boostDb
      });
      if (currentDeviceId !== nextDeviceId && wasMicActive) await audio.start();
    }
    renderRoomControls();
    for (const member of roomMembers) member.state = remotePlayerStates.get(member.user_id) || member.state || "idle";
    renderRoomParticipants();
    return roomMembers;
  } catch (error) {
    roomMembers = [];
    console.warn("Room member load:", error);
    $("participantCount").textContent = "Room data unavailable";
    const tags = $("participantNames");
    if (tags) tags.textContent = "Failed to load participant list";
    const notice = $("roomStageNotice");
    if (notice) {
      notice.textContent = `Tidak dapat memuat anggota room: ${error.message}`;
      notice.hidden = false;
      notice.classList.add("is-error");
    }
    return [];
  }
}

function renderRoomParticipants() {
  const canvas = $("roomStage");
  const width = 1920;
  const height = 1080;
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  canvas.style.aspectRatio = "16 / 9";
  const ctx = canvas.getContext("2d");
  const tags = $("participantNames");
  tags.replaceChildren();
  const notice = $("roomStageNotice");
  const visible = resolveRoomAvatarLayouts(roomMembers, width, height).slice(0, 4);
  $("participantCount").textContent = `${visible.length} / ${currentRoom?.capacity || 4} participants`;
  if (!visible.length) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (renderFrame) cancelAnimationFrame(renderFrame);
    renderFrame = 0;
    for (const entry of roomPreviewRenderers.values()) entry.renderer.stop();
    roomPreviewRenderers.clear();
    tags.textContent = "No participant data";
    if (notice) {
      notice.textContent = "Daftar peserta belum berhasil dimuat. Periksa koneksi room, lalu buka ulang Collaboration.";
      notice.hidden = false;
      notice.classList.remove("is-error");
    }
    return;
  }
  const hasAvatarAssets = visible.some(({ member }) => Object.values(member.assets || {}).some(Boolean));
  if (notice) {
    notice.textContent = hasAvatarAssets ? "" : "Peserta sudah terdaftar, tetapi PNG avatar belum tersedia. Unggah setidaknya ekspresi Idle di menu Character.";
    notice.hidden = hasAvatarAssets;
    notice.classList.remove("is-error");
  }
  const hostBackground = resolveRoomBackgroundPreferences(roomMembers);
  const hostBackgroundKey = JSON.stringify(hostBackground);
  if (!roomBackgroundRenderer) roomBackgroundRenderer = new AvatarRenderer(document.createElement("canvas"));
  if (roomBackgroundProfileKey !== hostBackgroundKey) {
    roomBackgroundRenderer.setPreferences(hostBackground);
    roomBackgroundProfileKey = hostBackgroundKey;
  }
  const visibleIds = new Set(visible.map(({ member }) => member.user_id));
  for (const [userId, entry] of roomPreviewRenderers) {
    if (!visibleIds.has(userId)) { entry.renderer.stop(); roomPreviewRenderers.delete(userId); }
  }
  for (const { member, spriteProfile, preferences } of visible) {
    let entry = roomPreviewRenderers.get(member.user_id);
    if (!entry) {
      const playerCanvas = document.createElement("canvas");
      entry = { canvas: playerCanvas, renderer: new AvatarRenderer(playerCanvas), profileKey: "", assetsKey: "", accessoriesKey: "" };
      roomPreviewRenderers.set(member.user_id, entry);
    }
    const playerWidth = Math.max(1, Math.round(canvas.width)), playerHeight = Math.max(1, canvas.height);
    if (entry.canvas.width !== playerWidth || entry.canvas.height !== playerHeight) {
      entry.canvas.width = playerWidth; entry.canvas.height = playerHeight;
    }
    const profileKey = JSON.stringify(spriteProfile);
    const assets = member.assets || {}, assetsKey = JSON.stringify(assets);
    const accessories = member.accessories || [], accessoriesKey = JSON.stringify(accessories);
    if (entry.profileKey !== profileKey) { entry.renderer.setPreferences(spriteProfile); entry.profileKey = profileKey; }
    if (entry.assetsKey !== assetsKey) { entry.renderer.setAssets(assets); entry.assetsKey = assetsKey; }
    if (entry.accessoriesKey !== accessoriesKey) { entry.renderer.setAccessories(accessories); entry.accessoriesKey = accessoriesKey; }
    entry.renderer.setRoomLayout(preferences);
    entry.renderer.setState(member.state === "talking" ? "talking" : "idle");
    entry.renderer.start();
    const state = member.state === "talking" ? "talking" : "idle";
    const tag = document.createElement("span");
    tag.className = `participant-tag ${state === "talking" ? "is-talking" : ""}`;
    const name = document.createElement("strong");
    name.textContent = member.username || "Participant";
    tag.append(name, document.createTextNode(state.toUpperCase()));
    tags.append(tag);
  }
  if (!renderFrame) renderFrame = requestAnimationFrame(drawRoomStageFrame);
}

function drawRoomCompositionGrid(ctx, width, height) {
  ctx.save();
  ctx.strokeStyle = "rgba(210,245,235,.98)";
  ctx.lineWidth = Math.max(18, Math.round(width / 100));
  ctx.setLineDash([Math.max(18, width / 90), Math.max(14, width / 120)]);
  for (let index = 1; index <= 2; index++) {
    const x = width * index / 3, y = height * index / 3;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.strokeStyle = "rgba(210,245,235,.95)";
  ctx.lineWidth = Math.max(12, Math.round(width / 150));
  ctx.strokeRect(width * .02, height * .02, width * .96, height * .96);
  ctx.restore();
}

function drawRoomCenterGuide(ctx, width, height) {
  const cx = width / 2, cy = height / 2, unit = Math.min(width, height) / 1080;
  const headR = 72 * unit, bodyW = 170 * unit, bodyH = 220 * unit;
  ctx.save(); ctx.translate(cx, cy);
  // Translucent fictional chibi mannequin: a stable center target for avatar placement.
  ctx.globalAlpha = 0.78;
  ctx.strokeStyle = "rgba(255,220,170,.98)"; ctx.fillStyle = "rgba(255,220,170,.28)";
  ctx.lineWidth = Math.max(7, 7 * unit);
  ctx.setLineDash([14 * unit, 10 * unit]);
  ctx.beginPath(); ctx.moveTo(-width * .16, 0); ctx.lineTo(width * .16, 0); ctx.moveTo(0, -height * .30); ctx.lineTo(0, height * .30); ctx.stroke(); ctx.setLineDash([]);
  ctx.beginPath(); ctx.arc(0, -bodyH * .72, headR, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.arc(0, -bodyH * .80, headR * 1.08, Math.PI * 1.08, Math.PI * 1.92); ctx.stroke();
  ctx.beginPath(); ctx.arc(-headR * .34, -bodyH * .73, 5 * unit, 0, Math.PI * 2); ctx.arc(headR * .34, -bodyH * .73, 5 * unit, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.roundRect(-bodyW / 2, -bodyH * .42, bodyW, bodyH * .92, 42 * unit); ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(-bodyW / 2, -bodyH * .25); ctx.lineTo(-bodyW * .92, bodyH * .02); ctx.lineTo(-bodyW * .72, bodyH * .36); ctx.moveTo(bodyW / 2, -bodyH * .25); ctx.lineTo(bodyW * .92, bodyH * .02); ctx.lineTo(bodyW * .72, bodyH * .36); ctx.stroke();
  ctx.font = "800 " + (24 * unit) + "px system-ui"; ctx.textAlign = "center"; ctx.fillStyle = "rgba(255,235,200,.98)";
  ctx.fillText("AVATAR CENTER", 0, bodyH * .72);
  ctx.restore();
}

function drawRoomStageFrame(now = performance.now()) {
  renderFrame = 0;
  if (!currentRoom) return;
  // Player renderers already animate independently. Composite the shared
  // preview at 30 fps instead of repainting a 1920x1080 canvas every display frame.
  if (now - lastRoomStageFrame >= 1000 / 30) {
    lastRoomStageFrame = now;
    const canvas = $("roomStage");
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    roomBackgroundRenderer?.drawBackgroundTo(ctx, canvas.width, canvas.height);
    const visible = resolveRoomAvatarLayouts(roomMembers, canvas.width, canvas.height).slice(0, 4);
    const showGrid = visible.some(({ member }) => member.overrides?.showGrid === true) || roomOverrides.showGrid === true;
    const showCenter = visible.some(({ member }) => member.overrides?.showCenterGuide === true) || roomOverrides.showCenterGuide === true;
    visible.forEach(({ member }) => {
      const entry = roomPreviewRenderers.get(member.user_id);
      if (entry?.canvas) ctx.drawImage(entry.canvas, 0, 0, canvas.width, canvas.height);
    });
    // The reference dummy is an overlay and must sit above opaque backgrounds.
    if (showCenter) drawRoomCenterGuide(ctx, canvas.width, canvas.height);
    if (showGrid) drawRoomCompositionGrid(ctx, canvas.width, canvas.height);
  }
  renderFrame = requestAnimationFrame(drawRoomStageFrame);
}

async function leaveRoom(restoreView = true) {
  if (roomChannel) {
    try { await broadcastPlayerState("idle"); } catch {}
    try { await roomChannel.untrack(); await supabase.removeChannel(roomChannel); } catch {}
    roomChannel = null;
  }
  if (currentRoom) {
    try { await api("leave_room", { room_id: currentRoom.id }); } catch (error) { console.warn("Leave room:", error); }
    if (profilePreferences.lastRoomId === currentRoom.id) {
      delete profilePreferences.lastRoomId;
      try { await api("profile_save", { display_name: currentUser.display_name || currentUser.username, preferences: profilePreferences }); } catch (error) { console.warn("Room restore pointer could not be cleared:", error.message); }
    }
  }
  if (renderFrame) cancelAnimationFrame(renderFrame);
  renderFrame = 0;
  if (layoutBroadcastTimer) { clearTimeout(layoutBroadcastTimer); layoutBroadcastTimer = 0; }
  if (roomLayoutSaveTimer) { clearTimeout(roomLayoutSaveTimer); roomLayoutSaveTimer = 0; }
  for (const entry of roomPreviewRenderers.values()) entry.renderer.stop();
  roomPreviewRenderers.clear();
  if (roomBackgroundRenderer) roomBackgroundRenderer.setPreferences({ background: { mode: "transparent" } });
  roomBackgroundProfileKey = "";
  currentRoom = null; roomMembers = []; remotePlayerStates.clear(); remotePlayerSequences.clear(); remoteLayoutSequences.clear(); roomPreviewImages.clear();
  generatedOverlayUrl = "";
  syncOverlayGeneratorButtons("Generate OBS Link", false, "generate");
  $("app").classList.remove("in-room");
  if (restoreView && currentUser) selectMenu("about");
}

async function generateOverlayLink(button = null) {
  const sourceButton = button || $("obsLinkButton") || $("roomObsLink");
  if (overlayGenerationBusy) return;
  if (generatedOverlayUrl) {
    $("overlayLinkUrl").value = generatedOverlayUrl;
    if (!$("overlayLinkDialog").open) $("overlayLinkDialog").showModal();
    try {
      if (sourceButton) { sourceButton.disabled = true; sourceButton.textContent = "Menyalin…"; }
      await copyText(generatedOverlayUrl);
      showToast("Link OBS berhasil disalin");
    } catch (error) {
      showToast(`Link siap, tetapi gagal disalin otomatis: ${error.message}`, "error");
    } finally {
      syncOverlayGeneratorButtons("Salin Link", false, "copy");
    }
    return;
  }

  overlayGenerationBusy = true;
  syncOverlayGeneratorButtons("Membuat link…", true, "generate");
  try {
    // The clean OBS URL has no editor controls. Its mouth state is driven by
    // this Creator session's microphone over the room's Realtime channel.
    // Creator is the only microphone capture endpoint. OBS Browser Source receives
    // idle/talking state over Realtime and never requests CEF microphone permission.
    if (!micEnabled) await startMicrophone();
    let room = currentRoom;
    if (!room) {
      // Reuse an active room first; this handles stale in-memory state after refresh.
      const active = await api("get_my_active_room");
      room = active.room || null;
    }
    if (!room) {
      try {
        const created = await api("create_room", { capacity: 1, purpose: "personal_overlay" });
        room = created.room;
      } catch (error) {
        if (!String(error?.message || error).includes("ALREADY_IN_ROOM")) throw error;
        const active = await api("get_my_active_room");
        room = active.room || null;
        if (!room) throw new Error("Akun masih tercatat berada di room aktif. Keluar dari room tersebut, lalu coba lagi.");
      }
    }
    if (!room?.id) throw new Error("Room aktif tidak ditemukan.");
    if (!currentRoom) {
      currentRoom = room;
      profilePreferences.lastRoomId = room.id;
      await api("profile_save", { display_name: currentUser.display_name || currentUser.username, preferences: profilePreferences });
      await subscribeRoom(room.id);
      await loadRoomMembers();
      await broadcastPlayerState(currentMicState);
    }
    const result = await api("issue_room_overlay", { room_id: room.id });
    if (!result?.room_id || !result?.overlay_token || String(result.overlay_token).length < 20) throw new Error("Server tidak mengembalikan kredensial overlay yang valid.");
    const url = new URL("overlay.html", document.baseURI);
    url.searchParams.set("room", result.room_id);
    url.searchParams.set("token", result.overlay_token);
    // Keep the generated OBS source clean: microphone state comes from the Creator session.
    // Keep every OBS output UI-free. Collaboration output uses the exact
    // internal preview canvas dimensions, while member position/scale are
    // read from the same persisted room overrides as Creator preview.
    if (room.purpose === "collaboration") {
      const stage = $("roomStage");
      const width = Math.max(320, Math.min(3840, Number(stage?.width) || 1920));
      const height = Math.max(320, Math.min(3840, Number(stage?.height) || 1080));
      if (width * height > 8294400) throw new Error("Resolusi preview Collaboration melebihi batas 8,3 megapiksel.");
      url.searchParams.set("width", String(width));
      url.searchParams.set("height", String(height));
    }
    generatedOverlayUrl = url.toString();
    $("overlayLinkUrl").value = generatedOverlayUrl;
    syncOverlayGeneratorButtons("Salin Link", false, "copy");
    $("overlayLinkDialog").showModal();
    showToast(micEnabled
      ? "Link OBS siap. Mikrofon Creator aktif; OBS menerima status suara melalui Realtime."
      : "Link OBS siap, tetapi mikrofon Creator belum aktif. Aktifkan Mic di Creator agar avatar bereaksi terhadap suara.", micEnabled ? "success" : "error");
  } catch (error) {
    syncOverlayGeneratorButtons("Generate OBS Link", false, "generate");
    showToast(`OBS Link belum bisa dibuat: ${error.message}`, "error");
  } finally {
    overlayGenerationBusy = false;
  }
}

async function loadAdminOverview() {
  try {
    const result = await api("admin_overview");
    $("adminUserCount").textContent = result.users.length;
    $("adminRoomCount").textContent = result.active_rooms;
    $("adminAssetCount").textContent = result.asset_count;
    const cleanupButton = document.createElement("button");
    cleanupButton.className = "button button-quiet";
    cleanupButton.textContent = `Retry pending Storage cleanup (${result.cleanup_pending_count || 0})`;
    cleanupButton.disabled = !(result.cleanup_pending_count > 0);
    cleanupButton.addEventListener("click", async () => {
      cleanupButton.disabled = true;
      try {
        const retry = await api("admin_retry_storage_cleanup");
        alert(`Storage cleanup: ${retry.processed} object(s) removed, ${retry.pending} still pending.`);
        await loadAdminOverview();
      } catch (error) {
        alert(`Storage cleanup retry failed: ${error.message}`);
        cleanupButton.disabled = false;
      }
    });
    const table = document.createElement("table"); table.className = "data-table";
    table.innerHTML = "<thead><tr><th>Username</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead>";
    const tbody = document.createElement("tbody");
    result.users.forEach(user => {
      const tr = document.createElement("tr");
      const tdName = document.createElement("td"); tdName.textContent = user.username;
      const tdRole = document.createElement("td"); tdRole.textContent = user.role;
      const tdStatus = document.createElement("td"); tdStatus.textContent = user.is_active ? "Active" : "Disabled";
      const tdActions = document.createElement("td");
      const view = document.createElement("button"); view.className = "button button-quiet"; view.textContent = "Inspect"; view.addEventListener("click", () => startAdminSupportView(user.id));
      tdActions.append(view);
      if (user.username === "paipai77" && user.role === "admin") {
        const pairRoot = document.createElement("button"); pairRoot.className = "button button-quiet"; pairRoot.textContent = "Pair another Admin device"; pairRoot.addEventListener("click", async () => { const issued = await api("admin_issue_pairing_code", { target_user_id: user.id }); alert(`One-time pairing code for @paipai77 (expires in ${issued.expires_in_hours} hours):\n\n${issued.pairing_code}`); });
        tdActions.append(pairRoot);
      }
      if (user.username !== "paipai77" && user.role !== "admin") {
        const role = document.createElement("button"); role.className = "button button-quiet"; role.textContent = "Change role"; role.addEventListener("click", async () => { const next = prompt("Role: user atau tester", user.role); if (!["user", "tester"].includes((next || "").toLowerCase())) return; await api("admin_set_role", { target_user_id: user.id, role: next.toLowerCase() }); await loadAdminOverview(); });
        const pair = document.createElement("button"); pair.className = "button button-quiet"; pair.textContent = "Pair device"; pair.addEventListener("click", async () => { const issued = await api("admin_issue_pairing_code", { target_user_id: user.id }); alert(`One-time device code for @${user.username} (expires in ${issued.expires_in_hours} hours):\n\n${issued.pairing_code}`); });
        const resetDevices = document.createElement("button"); resetDevices.className = "button button-quiet"; resetDevices.textContent = "Reset devices"; resetDevices.addEventListener("click", async () => { if (!confirm(`Revoke all paired devices for @${user.username} and issue a new one-time pairing code?`)) return; const reset = await api("admin_reset_devices", { target_user_id: user.id }); alert(`Old device sessions revoked. New pairing code for @${user.username}:\n\n${reset.pairing_code}`); });
        const toggle = document.createElement("button"); toggle.className = "button button-quiet"; toggle.textContent = user.is_active ? "Disable" : "Enable"; toggle.addEventListener("click", async () => { await api("admin_disable_user", { target_user_id: user.id, is_active: !user.is_active }); await loadAdminOverview(); });
        const remove = document.createElement("button"); remove.className = "button button-danger"; remove.textContent = "Delete"; remove.addEventListener("click", async () => { if (confirm(`Delete user ${user.username} and their uploaded assets? This cannot be undone.`)) { try { const result = await api("admin_delete_user", { target_user_id: user.id }); if (result.cleanup_pending > 0) alert(`Account deleted. ${result.cleanup_pending} Storage object(s) still need cleanup; use the Admin retry control.`); await loadAdminOverview(); } catch (error) { alert(`User deletion failed: ${error.message}`); } } });
        tdActions.append(role, pair, resetDevices, toggle, remove);
      }
      tr.append(tdName, tdRole, tdStatus, tdActions); tbody.append(tr);
    });
    table.append(tbody); $("adminUsersTable").replaceChildren(table);
    const rooms = document.createElement("table"); rooms.className = "data-table";
    rooms.innerHTML = "<thead><tr><th>Code</th><th>Host</th><th>Members</th><th>Status</th><th>Action</th></tr></thead>";
    const roomBody = document.createElement("tbody");
    (result.rooms || []).forEach(room => {
      const tr=document.createElement("tr");
      [room.room_code,room.host_username,`${room.member_count}/${room.capacity}`,room.status].forEach(value=>{const td=document.createElement("td");td.textContent=value??"—";tr.append(td);});
      const actionCell=document.createElement("td");
      const edit=document.createElement("button"); edit.className="button button-quiet"; edit.textContent="Edit"; edit.addEventListener("click",async()=>{const capacity=prompt("Room capacity (1-4)",String(room.capacity));if(capacity===null)return;const roomCode=prompt("Room code (4 digits)",room.room_code);if(roomCode===null)return;await api("admin_update_room",{room_id:room.id,capacity:Number(capacity),room_code:roomCode});await loadAdminOverview();}); actionCell.append(edit);
      if(room.status === "active") { const close=document.createElement("button"); close.className="button button-danger"; close.textContent="Close"; close.addEventListener("click",async()=>{if(confirm(`Close room ${room.room_code}?`)){await api("admin_close_room",{room_id:room.id});await loadAdminOverview();}}); actionCell.append(close); }
      tr.append(actionCell); roomBody.append(tr);
    });
    rooms.append(roomBody); $("adminRoomsTable").replaceChildren(rooms);
    const auditTitle = document.createElement("p");
    auditTitle.className = "muted";
    auditTitle.textContent = `${result.audit_count ?? 0} recorded actions · showing latest ${result.recent_audit?.length || 0}`;
    const auditTable = document.createElement("table"); auditTable.className = "data-table";
    auditTable.innerHTML = "<thead><tr><th>Time</th><th>Action</th><th>Actor ID</th><th>Target ID</th><th>Details</th></tr></thead>";
    const auditBody = document.createElement("tbody");
    (result.recent_audit || []).forEach(entry => {
      const tr = document.createElement("tr");
      const time = document.createElement("td"); time.textContent = new Date(entry.created_at).toLocaleString();
      const action = document.createElement("td"); action.textContent = entry.action;
      const actor = document.createElement("td"); actor.textContent = entry.actor_user_id || "system";
      const target = document.createElement("td"); target.textContent = entry.target_user_id || "—";
      const details = document.createElement("td"); details.textContent = JSON.stringify(entry.details || {});
      tr.append(time, action, actor, target, details); auditBody.append(tr);
    });
    auditTable.append(auditBody);
    $("adminAuditLog").replaceChildren(auditTitle, cleanupButton, auditTable);
  } catch (error) {
    $("adminUsersTable").textContent = `Admin API belum tersedia: ${error.message}`;
  }
}

async function createUser() {
  const username = prompt("Username baru (3–24 karakter, huruf/angka/_):");
  if (!username) return;
  const role = prompt("Role: user atau tester", "user");
  if (!["user", "tester"].includes((role || "").toLowerCase())) return alert("Role harus user atau tester.");
  try {
    const result = await api("admin_create_user", { username, role: role.toLowerCase() });
    alert(`Akun dibuat. Berikan kode pairing ini secara privat kepada pengguna (hanya tampil sekali):\n\n${result.pairing_code}`);
    await loadAdminOverview();
  } catch (error) { alert(`Gagal membuat akun: ${error.message}`); }
}

async function startAdminSupportView(userId) {
  try {
    const result = await api("admin_impersonation_start", { target_user_id: userId, reason: "Admin support / troubleshooting" });
    activeSupportSession = { token: result.support_session, targetId: userId, username: result.target.username };
    const detail = await api("admin_user_detail", { target_user_id: userId, support_session: result.support_session });
    const panel = document.createElement("div");
    panel.className = "support-view-card panel-card";
    panel.style.cssText = "margin:16px 20px;padding:14px;border:1px solid #d7b66b66;border-radius:14px;background:#d7b66b10";
    const heading = document.createElement("strong"); heading.textContent = `SUPPORT VIEW · @${detail.user.username}`;
    const note = document.createElement("p"); note.className = "muted"; note.textContent = "Read-only identity preview with separately authorized profile/file changes. This is not a user password/session takeover. Support session expires after 15 minutes and is audited.";
    const profile = detail.user.vio_profiles?.[0] || { preferences: {} };
    const displayNameField = settingField("Display name", "adminTargetDisplayName", detail.user.display_name || detail.user.username);
    const prefsField = document.createElement("div"); prefsField.className = "setting-field";
    const prefsLabel = document.createElement("label"); prefsLabel.textContent = "Profile preferences (JSON)";
    const prefsInput = document.createElement("textarea"); prefsInput.id = "adminTargetPreferences"; prefsInput.className = "text-input"; prefsInput.rows = 6; prefsInput.value = JSON.stringify(profile.preferences || {}, null, 2);
    prefsField.append(prefsLabel, prefsInput);
    const save = actionButton("Save user profile", async () => {
      let preferences; try { preferences = JSON.parse(prefsInput.value || "{}"); } catch { return alert("Profile preferences harus JSON valid."); }
      if (!preferences || typeof preferences !== "object" || Array.isArray(preferences)) return alert("Profile preferences harus berupa objek JSON.");
      const saved = await api("admin_update_profile", { target_user_id: userId, support_session: activeSupportSession?.token, display_name: $("adminTargetDisplayName").value, preferences });
      alert(saved.cleanup_pending
        ? "Profil diperbarui. File background lama masih menunggu penghapusan Storage; gunakan retry cleanup di Admin."
        : "Profil pengguna diperbarui dan tercatat di Audit Log.");
    }, true);
    const assetsTitle = document.createElement("h3"); assetsTitle.textContent = "Uploaded character assets";
    const assetsList = document.createElement("div"); assetsList.className = "asset-list";
    (detail.assets || []).forEach(asset => {
      const row = document.createElement("div"); row.className = "asset-row";
      const assetLabel = asset.name || asset.expression || asset.asset_type || "Uploaded asset";
      const label = document.createElement("span"); label.textContent = `${assetLabel} · ${asset.mime_type} · ${Math.ceil((Number(asset.size_bytes) || 0) / 1024)} KB`;
      row.append(label);
      if (asset.signed_url) { const link = document.createElement("a"); link.href = asset.signed_url; link.target = "_blank"; link.rel = "noopener"; link.textContent = "Open"; row.append(link); }
      const remove = actionButton("Delete file", async () => {
        if (!confirm(`Delete ${assetLabel} asset for @${detail.user.username}?`)) return;
        try {
          const result = await api("admin_delete_asset", { target_user_id: userId, asset_id: asset.id, asset_type: asset.asset_type || "expression", support_session: activeSupportSession?.token });
          if (result.cleanup_pending) alert("Asset reference removed, but Storage cleanup is still pending. Use the Admin retry control.");
          row.remove();
        } catch (error) { alert(`Asset deletion failed: ${error.message}`); }
      });
      row.append(remove); assetsList.append(row);
    });
    if (!detail.assets?.length) assetsList.textContent = "No uploaded assets.";
    const exit = actionButton("Exit support view", async () => {
      await api("admin_impersonation_end", { support_session: activeSupportSession?.token });
      activeSupportSession = null;
      panel.remove();
      await loadAdminOverview();
    }, true);
    panel.append(heading, note, displayNameField, prefsField, save, assetsTitle, assetsList, exit);
    $("adminUsersTable").after(panel);
  } catch (error) { alert(`Support view gagal: ${error.message}`); }
}

function setupEvents() {
  $("sidebarToggle").addEventListener("click", () => {
    const side = $("sidebar");
    if (window.matchMedia("(max-width: 760px)").matches) {
      setMobileMenuOpen(!$("app").classList.contains("mobile-menu-open"));
      return;
    }
    side.classList.toggle("is-collapsed");
    const collapsed = side.classList.contains("is-collapsed");
    $("sidebarToggle").textContent = collapsed ? "›" : "‹";
    $("sidebarToggle").title = collapsed ? "Expand sidebar" : "Collapse sidebar";
    $("sidebarToggle").setAttribute("aria-label", $("sidebarToggle").title);
  });
  $("mobileMenuButton").addEventListener("click", () => {
    setMobileMenuOpen(!$("app").classList.contains("mobile-menu-open"));
  });
  $("mobileMenuBackdrop").addEventListener("click", closeMobileMenu);
  $("mobileBottomNav").addEventListener("click", event => {
    const button = event.target.closest("[data-dock-target]");
    if (button) selectMobileDock(button.dataset.dockTarget);
  });
  $("usernameInput").addEventListener("input", () => {
    const isRootAdmin = $("usernameInput").value.trim().toLowerCase() === "paipai77";
    $("pairingLabel").textContent = isRootAdmin ? "One-time Admin bootstrap token" : "Kode pairing perangkat";
    $("pairingInput").placeholder = isRootAdmin ? "Token setup Admin sekali pakai" : "Kode sekali pakai dari Admin";
    $("pairingHint").textContent = isRootAdmin
      ? "Hanya untuk aktivasi Superuser pertama. Simpan token di server, bukan di repository."
      : "Hanya diperlukan pada perangkat baru atau setelah sesi dihapus. Bukan password.";
  });
  $("loginForm").addEventListener("submit", async event => {
    event.preventDefault();
    const username = $("usernameInput").value.trim().toLowerCase();
    const pairing = $("pairingInput").value.trim();
    $("loginButton").disabled = true;
    try { await login(username, pairing); }
    catch (error) { showMessage("loginMessage", error.message, "error"); if (/pairing|pasangkan/i.test(error.message)) $("pairingWrap").hidden = false; }
    finally {
      // Bootstrap/pairing credentials are one-time secrets. Never leave them
      // visible in the form after either success or failure.
      $("pairingInput").value = "";
      $("loginButton").disabled = false;
    }
  });
  $("logoutButton").addEventListener("click", () => { closeMobileMenu(); logout(); });
  $("topRoomButton").addEventListener("click", openRoomChooser);
  $("exitRoom").addEventListener("click", () => leaveRoom(true));
  $("copyRoomCode").addEventListener("click", async () => { if (currentRoom) { try { await copyText(currentRoom.room_code); showToast("Kode room disalin"); } catch (error) { showToast(error.message, "error"); } } });
  $("closeOverlayLink").addEventListener("click", () => $("overlayLinkDialog").close());
  $("copyOverlayLink").addEventListener("click", async () => { try { await copyText(generatedOverlayUrl); showToast("Link OBS disalin"); } catch (error) { showToast(error.message, "error"); } });
  $("openOverlayPreview").addEventListener("click", () => { if (generatedOverlayUrl) window.open(generatedOverlayUrl, "_blank", "noopener,noreferrer"); });
  $("avatarScaleDecrease").addEventListener("click", () => changeAvatarScale(-5));
  $("avatarScaleIncrease").addEventListener("click", () => changeAvatarScale(5));
  updateAvatarScaleWidget();
  $("obsLinkButton").addEventListener("click", () => generateOverlayLink($("obsLinkButton")));
  $("roomObsLink").addEventListener("click", () => generateOverlayLink($("roomObsLink")));
  $("micToggleButton").addEventListener("click", () => micEnabled ? stopMicrophone() : startMicrophone());
  $("roomMicToggleButton").addEventListener("click", () => micEnabled ? stopMicrophone() : startMicrophone());
  updateMicToggleButtons();
  $("createUserButton").addEventListener("click", createUser);
  $("refreshRoomsButton").addEventListener("click", loadAdminOverview);
}

async function boot() {
  setupEvents();
  const configured = await loadConfig();
  if (!configured) { showView("loginGate"); return; }
  const { data: { session } } = await supabase.auth.getSession();
  if (session) {
    try {
      const identity = await api("me");
      showMessage("loginMessage", `Perangkat ini terhubung ke @${identity.user.username}. Masukkan username untuk melanjutkan.`, "info");
    } catch {
      // Keep the login gate visible; a fresh device will be paired by Admin.
    }
  }
  showView("loginGate");
}

boot().catch(error => {
  console.error("Vio Studio boot error:", error);
  showMessage("loginMessage", `Gagal memulai aplikasi: ${error.message}`, "error");
});
