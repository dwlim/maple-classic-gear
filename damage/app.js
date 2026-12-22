const MONSTERS_URL = "https://osmsdataexplorer.com/data/api/v1/monsters.json";
const ITEMS_URL = "https://osmsdataexplorer.com/data/api/v1/items.json";
const LOADOUT_KEY = "maple-gearbook-v1";
const CATALOG_KEY = "maple-gearbook-osms-cache-v1";
const statKeys = ["STR", "DEX", "INT", "LUK", "WATK", "MATK"];
const osmsKeys = { STR: "incSTR", DEX: "incDEX", INT: "incINT", LUK: "incLUK", WATK: "incWAT", MATK: "incMAD" };
const packedSlots = ["Head", "Earring", "Top", "Bottom", "Overall", "Cape", "Glove", "Shoes", "Weapon", "Shield", "Pet Equip"];

// MeowDB's damage formula uses a separate multiplier for each weapon action.
// Keeping swing and stab named matters for warrior skills, where one animation
// can be selected instead of blending both actions into one range.
const weaponActions = {
  "1H Sword": { swing: 2.0, stab: 2.0 },
  "2H Sword": { swing: 2.5, stab: 2.5 },
  "1H Axe": { swing: 2.6, stab: 1.4 },
  "2H Axe": { swing: 3.0, stab: 2.0 },
  "1H Blunt Weapon": { swing: 2.6, stab: 1.4 },
  "2H Blunt Weapon": { swing: 3.0, stab: 2.0 },
  Spear: { swing: 1.5, stab: 3.5 },
  Polearm: { swing: 3.5, stab: 1.5 },
  Dagger: { swing: 1.0, stab: 2.0 },
  Bow: { swing: 2.5, stab: 2.5 },
  Crossbow: { swing: 2.7, stab: 2.7 },
  Claw: { swing: 2.5, stab: 2.5 },
};

const profiles = {
  warrior: {
    label: "Warrior", primary: "STR", secondary: "DEX", attack: "WATK", defaultAttack: 50, primaryFactor: 4,
    skills: { powerStrike: ["Power Strike", 2.6], slashBlast: ["Slash Blast", 2.6] }, defaultSkill: "powerStrike"
  },
  bowman: {
    label: "Bowman", primary: "DEX", secondary: "STR", attack: "WATK", defaultAttack: 50, primaryFactor: 3.4,
    skills: { arrowBlow: ["Arrow Blow", 2.4], arrowBomb: ["Arrow Bomb", 2.6] }, defaultSkill: "arrowBlow"
  },
  thief: {
    label: "Thief", primary: "LUK", secondary: "DEX", attack: "WATK", defaultAttack: 50, primaryFactor: 3.6,
    skills: { luckySeven: ["Lucky Seven", 1.4], savageBlow: ["Savage Blow", 4.5] }, defaultSkill: "luckySeven"
  },
  mage: {
    label: "Mage", primary: "INT", secondary: "LUK", attack: "MATK", defaultAttack: 50, primaryFactor: 1,
    skills: { magicClaw: ["Magic Claw", 2], holyArrow: ["Holy Arrow", 2.6], fireArrow: ["Fire Arrow", 2.6], coldBeam: ["Cold Beam", 2.6] }, defaultSkill: "magicClaw"
  }
};

const $ = (id) => document.getElementById(id);
const classInput = $("classInput");
const skillInput = $("skillInput");
const levelInput = $("levelInput");
const primaryInput = $("primaryInput");
const secondaryInput = $("secondaryInput");
const masteryInput = $("masteryInput");
const attackInput = $("attackInput");
const bonusAttackInput = $("bonusAttackInput");
const actionInput = $("actionInput");
const actionControl = $("actionControl");
const searchInput = $("monsterSearch");
let monsters = [];
let loadout = {
  STR: 0, DEX: 0, INT: 0, LUK: 0, WATK: 0, MATK: 0,
  requirements: { STR: 0, DEX: 0, INT: 0, LUK: 0 },
  weaponType: "",
};

function number(value, fallback = 0) {
  const result = Number(value);
  return Number.isFinite(result) ? result : fallback;
}

function statValue(stats, key) {
  return number(stats?.[key]);
}

function sourceStats(item, catalogItems) {
  const source = catalogItems.find((candidate) => String(candidate.id) === String(item.id));
  const stats = { ...(source?.stats || {}), ...(item.baseStats || {}) };
  if (Array.isArray(item.scrolls)) {
    item.scrolls.forEach((entry) => {
      const scroll = catalogItems.find((candidate) => String(candidate.id) === String(entry?.id));
      const count = number(entry?.count);
      if (scroll?.scroll?.stats) Object.entries(scroll.scroll.stats).forEach(([key, value]) => { stats[key] = statValue(stats, key) + count * number(value); });
    });
  }
  return stats;
}

function decodeVarint(bytes, cursor) {
  let value = 0;
  let multiplier = 1;
  while (cursor.index < bytes.length) {
    const byte = bytes[cursor.index++];
    value += (byte & 127) * multiplier;
    if (!(byte & 128)) return value;
    multiplier *= 128;
  }
  throw new Error("Invalid shared loadout");
}

function decodeCompactState(value) {
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  const cursor = { index: 0 };
  if (decodeVarint(bytes, cursor) !== 1) throw new Error("Unsupported shared loadout");
  const mask = decodeVarint(bytes, cursor);
  const state = { v: 7, g: {} };
  packedSlots.forEach((slot, index) => {
    if (!(mask & (1 << index))) return;
    const id = decodeVarint(bytes, cursor);
    const scrolls = [];
    const scrollCount = decodeVarint(bytes, cursor);
    for (let count = 0; count < scrollCount; count += 1) scrolls.push({ id: decodeVarint(bytes, cursor), count: decodeVarint(bytes, cursor) });
    const failedScrolls = decodeVarint(bytes, cursor);
    const baseStats = {};
    const baseStatCount = decodeVarint(bytes, cursor);
    for (let count = 0; count < baseStatCount; count += 1) {
      const statIndex = decodeVarint(bytes, cursor);
      const encoded = decodeVarint(bytes, cursor);
      baseStats[osmsKeys[statKeys[statIndex]]] = encoded % 2 ? -(encoded + 1) / 2 : encoded / 2;
    }
    state.g[slot] = { id, scrolls, failedScrolls, baseStats };
  });
  if (cursor.index !== bytes.length) throw new Error("Invalid shared loadout");
  return state;
}

async function readSharedLoadout() {
  const value = location.hash.slice(1);
  if (!value) return null;
  if (value[0] === "b") return decodeCompactState(value.slice(1));
  if (value[0] !== "d" && value[0] !== "z") return null;
  if (!("DecompressionStream" in window)) return null;
  const binary = atob(value.slice(1).replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(value[0] === "d" ? "deflate" : "gzip"));
  return JSON.parse(new TextDecoder().decode(await new Response(stream).arrayBuffer()));
}

function readLoadout(savedState, catalogItems) {
  loadout = {
    STR: 0, DEX: 0, INT: 0, LUK: 0, WATK: 0, MATK: 0,
    requirements: { STR: 0, DEX: 0, INT: 0, LUK: 0 },
    levelRequirement: 1,
    weaponType: "",
  };
  try {
    const saved = savedState || JSON.parse(localStorage.getItem(LOADOUT_KEY) || "null");
    const cache = JSON.parse(localStorage.getItem(CATALOG_KEY) || "null");
    const items = catalogItems || (Array.isArray(cache?.items) ? cache.items : []);
    const slots = saved?.g || {};
    Object.values(slots).forEach((entry) => {
      if (!entry?.id) return;
      const source = items.find((candidate) => String(candidate.id) === String(entry.id));
      const stats = sourceStats(entry, items);
      statKeys.forEach((key) => { loadout[key] += statValue(stats, osmsKeys[key]); });
    });
    // An item's own bonuses cannot help meet that item's equip requirement.
    Object.values(slots).forEach((entry) => {
      if (!entry?.id) return;
      const source = items.find((candidate) => String(candidate.id) === String(entry.id));
      const itemStats = sourceStats(entry, items);
      loadout.levelRequirement = Math.max(loadout.levelRequirement, statValue(source?.stats, "reqLevel"));
      ["STR", "DEX", "INT", "LUK"].forEach((key) => {
        const otherGearBonus = loadout[key] - statValue(itemStats, osmsKeys[key]);
        loadout.requirements[key] = Math.max(
          loadout.requirements[key],
          Math.max(0, statValue(source?.stats, `req${key}`) - otherGearBonus),
        );
      });
    });
    const equipped = Object.keys(slots).filter((slot) => slots[slot]?.id && /weapon/i.test(slot));
    const weapon = equipped.length
      ? slots[equipped[0]]
      : Object.values(slots).find((entry) => /weapon|bow|claw|dagger|spear|staff|wand/i.test(entry?.name || ""));
    if (weapon?.id) {
      const weaponSource = items.find((candidate) => String(candidate.id) === String(weapon.id));
      loadout.weaponType = weaponSource?.weapon?.type || "";
    }
    if (equipped.length === 0 && weapon) {
      // Older saved states may use a generic equipment slot name.
      loadout.WATK += statValue(sourceStats(weapon, items), osmsKeys.WATK);
    }
  } catch (error) {
    console.warn("Could not read saved loadout", error);
  }
  const total = loadout.STR + loadout.DEX + loadout.INT + loadout.LUK + loadout.WATK + loadout.MATK;
  $("loadoutStatus").textContent = total
    ? `Saved loadout bonuses: +${loadout.STR} STR · +${loadout.DEX} DEX · +${loadout.INT} INT · +${loadout.LUK} LUK · +${loadout.WATK} WATK · +${loadout.MATK} MATK`
    : "No saved loadout bonuses found.";
  updateInputs();
}

function updateActionControl() {
  const warriorSkill = classInput.value === "warrior" && ["powerStrike", "slashBlast"].includes(skillInput.value);
  actionControl.hidden = !warriorSkill;
  if (warriorSkill) actionInput.value = "stronger";
}

function updateSkillOptions() {
  const profile = profiles[classInput.value];
  skillInput.innerHTML = Object.entries(profile.skills).map(([value, [label]]) => `<option value="${value}">${label}</option>`).join("");
  skillInput.value = profile.defaultSkill;
  updateActionControl();
  attackInput.value = number(attackInput.value, profile.defaultAttack) || profile.defaultAttack;
  $("attackLabel").textContent = profile.attack === "MATK" ? "Magic attack from gear" : "Weapon attack from gear";
  $("bonusAttackLabel").textContent = profile.attack === "MATK" ? "Magic Attack Power (potions)" : "Attack Power (pots/rage)";
  attackInput.dataset.stat = profile.attack;
  updateInputs();
  render();
}

function optimizeStats() {
  const profile = profiles[classInput.value];
  const level = Math.max(1, Math.floor(number(levelInput.value, 1)));
  // MapleStory starts with 25 total base stats at level 1 and adds 5 per level.
  // Four points in each non-damage stat (INT and LUK) must remain allocated.
  const basePool = 20 + level * 5;
  const reservedBase = 8;
  const allocatablePool = Math.max(0, basePool - reservedBase);
  // Requirements already represent the minimum base stat after accounting
  // for bonuses from the other equipped items; do not subtract gear bonuses again.
  const secondaryRequirement = Math.max(0, loadout.requirements[profile.secondary]);
  const primaryRequirement = Math.max(0, loadout.requirements[profile.primary]);
  const secondaryBase = Math.min(allocatablePool, secondaryRequirement);
  const primaryBase = Math.max(0, allocatablePool - secondaryBase);
  return {
    level,
    basePool,
    reservedBase,
    allocatablePool,
    primaryBase,
    secondaryBase,
    primary: primaryBase + loadout[profile.primary],
    secondary: secondaryBase + loadout[profile.secondary],
    primaryRequirement,
    secondaryRequirement,
    primaryShortfall: Math.max(0, primaryRequirement - primaryBase),
  };
}

function minimumEquipLevel(profile) {
  const requiredBase = Math.max(0, loadout.requirements[profile.primary]) + Math.max(0, loadout.requirements[profile.secondary]);
  // Keep the default 4 INT and 4 LUK while checking whether the remaining
  // base-stat pool can satisfy the equipped item requirements.
  const statLevel = Math.ceil((requiredBase + 8 - 20) / 5);
  return Math.min(200, Math.max(1, loadout.levelRequirement, statLevel));
}

function updateInputs() {
  const profile = profiles[classInput.value];
  if (!levelInput.dataset.edited) levelInput.value = minimumEquipLevel(profile);
  const plan = optimizeStats();
  if (!primaryInput.dataset.edited) primaryInput.value = plan.primaryBase;
  if (!secondaryInput.dataset.edited) secondaryInput.value = plan.secondaryBase;
  if (!attackInput.dataset.edited) attackInput.value = number(loadout[profile.attack], 0) || profile.defaultAttack;
  const requirementNote = plan.primaryShortfall
    ? ` · Warning: primary requirement is ${plan.primaryShortfall} point${plan.primaryShortfall === 1 ? "" : "s"} short`
    : "";
  $("statPlan").textContent = `Auto allocation: ${plan.secondaryBase} base ${profile.secondary} for item requirements, ${plan.primaryBase} base ${profile.primary} from ${plan.allocatablePool} damage-stat points (${plan.basePool} total, including 4 INT + 4 LUK)${requirementNote}`;
}

function damageRange() {
  const profile = profiles[classInput.value];
  const [, multiplier] = profile.skills[skillInput.value] || ["", 1];
  const skillHits = classInput.value === "thief" && skillInput.value === "luckySeven" ? 2 : 1;
  const primary = number(primaryInput.value) + loadout[profile.primary];
  const secondary = number(secondaryInput.value) + loadout[profile.secondary];
  const attack = number(attackInput.value, profile.defaultAttack);
  const attackPower = Math.max(0, number(bonusAttackInput.value));
  const masteryLevel = Math.min(10, Math.max(0, number(masteryInput.value, 10)));
  const mastery = (masteryLevel / 10 + 0.1) * 0.7;

  if (profile.attack === "MATK") {
    // MeowDB: MagicTotal = floor(INT / 2) + equipment/scroll/buff MATK.
    const magicTotal = Math.floor(primary / 2) + attack + attackPower;
    const gameLow = magicTotal * (1 + primary * mastery / 125);
    const gameHigh = magicTotal * (1 + primary / 125);
    const skillLow = gameLow * multiplier * skillHits;
    const skillHigh = gameHigh * multiplier * skillHits;
    return {
      game: { min: Math.max(1, Math.floor(gameLow)), max: Math.max(1, Math.floor(gameHigh)) },
      skill: { min: Math.max(1, Math.floor(skillLow)), max: Math.max(1, Math.floor(skillHigh)) },
    };
  }

  const action = weaponActions[loadout.weaponType];
  const luckySeven = classInput.value === "thief" && skillInput.value === "luckySeven";
  // Lucky Seven uses its fixed projectile multiplier and mastery term.
  const physicalMastery = luckySeven ? 0.5 : mastery;
  const minMultiplier = luckySeven ? 3.0 : action ? Math.min(action.swing, action.stab) : (profile.primaryFactor || 1);
  const maxMultiplier = luckySeven ? 3.0 : action ? Math.max(action.swing, action.stab) : (profile.primaryFactor || 1);
  const warriorSkill = classInput.value === "warrior" && ["powerStrike", "slashBlast"].includes(skillInput.value);
  // Warrior Power Strike and Slash Blast use one physical animation at a time.
  // Default to the stronger action, while allowing the user to choose swing or
  // stab explicitly. Other classes retain the full weapon-action envelope.
  const selectedMultiplier = warriorSkill && action
    ? (actionInput.value === "swing" ? action.swing : actionInput.value === "stab" ? action.stab : Math.max(action.swing, action.stab))
    : null;
  const lowAction = selectedMultiplier ?? minMultiplier;
  const highAction = selectedMultiplier ?? maxMultiplier;
  // Physical damage: S × WATK × (base roll + (primary × weapon action
  // multiplier + secondary) / 100). Mastery changes the low-end primary term.
  // MeowDB physical formula:
  // WATK × (base roll + (Primary × WeaponMult + Secondary) / 100 + AP / 50).
  const attackPowerTerm = attackPower / 50;
  const gameLow = attack * (0.8 + (primary * physicalMastery * lowAction + secondary) / 100 + attackPowerTerm);
  const gameHigh = attack * (1.0 + (primary * highAction + secondary) / 100 + attackPowerTerm);
  const skillLow = gameLow * multiplier * skillHits;
  const skillHigh = gameHigh * multiplier * skillHits;
  return {
    game: { min: Math.max(1, Math.floor(gameLow)), max: Math.max(1, Math.floor(gameHigh)) },
    skill: { min: Math.max(1, Math.floor(skillLow)), max: Math.max(1, Math.floor(skillHigh)) },
  };
}

function isExcludedMonster(monster) {
  const id = number(monster.id);
  // OSMS marks bosses directly; the 900xxx/910xxx records are seasonal or test/event entries.
  return monster.is_boss === true || (id >= 900000 && id < 920000) || id >= 9990000;
}

function monsterStats(monster) {
  const stats = monster.stats || {};
  return {
    hp: number(monster.hp),
    pDefense: number(stats.PDDamage ?? stats.PDefense ?? stats.PDef),
    mDefense: number(stats.MDDamage ?? stats.MDefense ?? stats.MDef),
  };
}

function hitInfo(monster) {
  const { hp, pDefense, mDefense } = monsterStats(monster);
  const range = damageRange();
  const defense = classInput.value === "mage" ? mDefense : pDefense;
  // Classic defense is a multiplier, not flat damage subtraction:
  // defended damage = raw damage × 100 / (effective defense + 100).
  const min = Math.max(1, Math.floor(range.skill.min * 100 / (defense + 100)));
  const max = Math.max(1, Math.floor(range.skill.max * 100 / (defense + 100)));
  const safeHits = Math.max(1, Math.ceil(hp / min));
  const optimisticHits = Math.max(1, Math.ceil(hp / max));
  const exp = number(monster.exp);
  const expPerAttack = exp / safeHits;
  return { hp, defense, min, max, safeHits, optimisticHits, exp, expPerAttack };
}

function hitLabel(info) {
  if (info.safeHits === 1) return ["1 shot", "one"];
  if (info.safeHits === 2) return ["2 shots", "two"];
  if (info.optimisticHits < info.safeHits) return [`${info.optimisticHits}–${info.safeHits}`, "many"];
  return [`${info.safeHits} shots`, "many"];
}

function render() {
  $("defenseHeader").textContent = classInput.value === "mage" ? "M.DEF" : "P.DEF";
  const query = searchInput.value.trim().toLowerCase();
  const visible = monsters.filter((monster) => String(monster.name || "").toLowerCase().includes(query)).sort((a, b) => hitInfo(b).expPerAttack - hitInfo(a).expPerAttack || hitInfo(a).safeHits - hitInfo(b).safeHits || String(a.name).localeCompare(String(b.name)));
  let one = 0; let two = 0;
  const rows = visible.map((monster) => {
    const info = hitInfo(monster);
    const [label, kind] = hitLabel(info);
    if (info.safeHits === 1) one += 1;
    if (info.safeHits <= 2) two += 1;
    return `<tr><td class="monster-name">${monster.name || "Unknown"}<small>${monster.id ?? ""}</small></td><td>${monster.level ?? "—"}</td><td>${info.hp.toLocaleString()}</td><td>${info.exp.toLocaleString()}</td><td>${info.expPerAttack.toFixed(1)}</td><td>${info.defense.toLocaleString()}</td><td>${info.min.toLocaleString()}–${info.max.toLocaleString()}</td><td><span class="hit-badge ${kind}">${label}</span></td></tr>`;
  }).join("");
  $("monsterRows").innerHTML = rows || `<tr><td colspan="8" class="empty">No monsters match this search.</td></tr>`;
  $("oneShotCount").textContent = one.toLocaleString();
  $("twoShotCount").textContent = two.toLocaleString();
  const range = damageRange();
  $("gameDamageRange").textContent = `${range.game.min.toLocaleString()}–${range.game.max.toLocaleString()}`;
  $("damageRange").textContent = `${range.skill.min.toLocaleString()}–${range.skill.max.toLocaleString()}`;
  $("monsterCount").textContent = `${visible.length.toLocaleString()} regular monsters shown · sorted by EXP per conservative attack`;
}

async function loadMonsters() {
  try {
    const response = await fetch(MONSTERS_URL);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const list = Array.isArray(data) ? data : (data.monsters || data.data || []);
    monsters = list.filter((monster) => number(monster.hp) > 0 && !isExcludedMonster(monster)).sort((a, b) => number(a.level) - number(b.level) || String(a.name).localeCompare(String(b.name)));
    render();
  } catch (error) {
    $("monsterRows").innerHTML = `<tr><td colspan="8" class="empty empty-error">Monster data could not be loaded. Refresh to try again.</td></tr>`;
    $("monsterCount").textContent = error.message;
  }
}

[classInput, skillInput, levelInput, primaryInput, secondaryInput, masteryInput, attackInput, bonusAttackInput, actionInput].forEach((input) => {
  input.addEventListener("input", () => {
    if (![classInput, skillInput].includes(input)) input.dataset.edited = "true";
    if (input === levelInput) {
      delete primaryInput.dataset.edited;
      delete secondaryInput.dataset.edited;
      updateInputs();
    }
    render();
  });
  input.addEventListener("change", () => {
    if (input === classInput) {
      delete primaryInput.dataset.edited;
      delete secondaryInput.dataset.edited;
      updateSkillOptions();
    } else if (input === skillInput) {
      updateActionControl();
      render();
    } else if (input === levelInput) {
      delete primaryInput.dataset.edited;
      delete secondaryInput.dataset.edited;
      updateInputs();
      render();
    } else render();
  });
});
searchInput.addEventListener("input", render);
$("refreshLoadout").addEventListener("click", () => { Object.values({ primaryInput, secondaryInput, attackInput }).forEach((input) => { delete input.dataset.edited; }); readLoadout(); render(); });
async function initialize() {
  let saved = null;
  let items = [];
  try {
    saved = await readSharedLoadout();
  } catch (error) {
    $("loadoutStatus").textContent = `Shared loadout could not be read: ${error.message}`;
  }
  try {
    const cached = JSON.parse(localStorage.getItem(CATALOG_KEY) || "null");
    items = Array.isArray(cached?.items) ? cached.items : [];
    if (!items.length) {
      const response = await fetch(ITEMS_URL);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      items = await response.json();
      localStorage.setItem(CATALOG_KEY, JSON.stringify({ version: 1, savedAt: Date.now(), items }));
    }
  } catch (error) {
    console.warn("Could not load equipment catalog", error);
  }
  readLoadout(saved, items);
  updateSkillOptions();
  loadMonsters();
}

initialize();
