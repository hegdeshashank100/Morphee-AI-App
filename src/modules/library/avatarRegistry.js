/**
 * avatarRegistry.js — Scalable Avatar Metadata Registry & Query Engine.
 *
 * CRITICAL ARCHITECTURAL ROLE:
 * Maintains lightweight metadata for 100+ avatar definitions without instantiating
 * or loading VRM 3D meshes into GPU memory. Supports instant search, presentation filtering,
 * category filtering, tag queries, favorites, and usage tracking.
 *
 * SEPARATION OF CONCERNS:
 * Avatar Definition (Metadata) != Loaded Avatar Resource != AvatarInstance in GPU VRAM.
 */

export const AVATAR_CATEGORIES = ['all', 'anime', 'stylized', 'community'];

/**
 * Verified base avatars present and verified in the Morphee AI project.
 * Curated to exactly 10 avatars: 4 Male, 6 Female.
 * All models have local offline assets in public/avatars/ and thumbnails in public/avatar-previews/.
 */
export const INITIAL_AVATAR_DEFINITIONS = [
  // ─── FEMALE AVATARS (5) ───
  {
    id: 'avatar_b',
    name: 'Hana',
    presentation: 'female',
    gender: 'female',
    category: 'anime',
    style: 'anime',
    tags: ['vroid', 'female', 'student', 'sample', 'core', 'bundled', 'default'],
    emoji: '👩',
    thumbnail: '/avatar-previews/avatar_b.webp',
    thumbnailPath: '/avatar-previews/avatar_b.webp',
    url: '/avatars/AvatarSample_B.vrm',
    modelPath: '/avatars/AvatarSample_B.vrm',
    localUrl: '/avatars/AvatarSample_B.vrm',
    fallbackUrl: 'https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/stable/AvatarSample_B.vrm',
    source: 'VRoid Studio Sample Model',
    sourceUrl: 'https://vroid.pixiv.help/hc/en-us/articles/4402614652569',
    license: 'VRoid Sample Model Terms',
    licenseUrl: 'https://vroid.pixiv.help/hc/en-us/articles/4402614652569',
    attribution: '(c) pixiv Inc. VRoid Studio Sample Character B',
    verified: true,
    bundled: true,
    loadingPriority: 'high',
    cachePriority: 'high',
    description: 'Standard VRoid anime female student avatar with blazer uniform, dark hair, and expressive ARKit-compatible shape keys.'
  },
  {
    id: 'avatar_a',
    name: 'Yuki',
    presentation: 'female',
    gender: 'female',
    category: 'anime',
    style: 'anime',
    tags: ['vroid', 'female', 'casual', 'core', 'bundled'],
    emoji: '👧',
    thumbnail: '/avatar-previews/avatar_a.webp',
    thumbnailPath: '/avatar-previews/avatar_a.webp',
    url: '/avatars/AvatarSample_A.vrm',
    modelPath: '/avatars/AvatarSample_A.vrm',
    localUrl: '/avatars/AvatarSample_A.vrm',
    fallbackUrl: 'https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/stable/AvatarSample_A.vrm',
    source: 'VRoid Studio Sample Model',
    sourceUrl: 'https://vroid.pixiv.help/hc/en-us/articles/4402614652569',
    license: 'VRoid Sample Model Terms',
    licenseUrl: 'https://vroid.pixiv.help/hc/en-us/articles/4402614652569',
    attribution: '(c) pixiv Inc. VRoid Studio Sample Character A',
    verified: true,
    bundled: true,
    loadingPriority: 'normal',
    cachePriority: 'normal',
    description: 'VRoid anime girl character in modern casual attire with red short-sleeve top and dark denim.'
  },
  {
    id: 'avatar_shibu',
    name: 'Aiko',
    presentation: 'female',
    gender: 'female',
    category: 'stylized',
    style: 'modern',
    tags: ['vroid', 'female', 'stylized', 'modern', 'casual', 'bundled'],
    emoji: '👩',
    thumbnail: '/avatar-previews/avatar_shibu.webp',
    thumbnailPath: '/avatar-previews/avatar_shibu.webp',
    url: '/avatars/Sendagaya_Shibu.vrm',
    modelPath: '/avatars/Sendagaya_Shibu.vrm',
    localUrl: '/avatars/Sendagaya_Shibu.vrm',
    fallbackUrl: 'https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/beta/Sendagaya_Shibu.vrm',
    source: 'VRoid Sendagaya Shibu',
    sourceUrl: 'https://vroid.pixiv.help/hc/en-us/articles/4402614652569',
    license: 'CC0 1.0 Universal',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    attribution: '(c) pixiv Inc. Sendagaya Shibu (CC0 1.0)',
    verified: true,
    bundled: true,
    loadingPriority: 'normal',
    cachePriority: 'normal',
    description: 'Complete stylized female student character with brown bob hair, layered jacket, and pleated skirt.'
  },
  {
    id: 'avatar_victoria',
    name: 'Fantasy Female',
    presentation: 'female',
    gender: 'female',
    category: 'anime',
    style: 'fantasy',
    tags: ['vroid', 'female', 'fantasy', 'gothic', 'dress', 'bundled'],
    emoji: '🧝‍♀️',
    thumbnail: '/avatar-previews/avatar_victoria.webp',
    thumbnailPath: '/avatar-previews/avatar_victoria.webp',
    url: '/avatars/Victoria_Rubin.vrm',
    modelPath: '/avatars/Victoria_Rubin.vrm',
    localUrl: '/avatars/Victoria_Rubin.vrm',
    fallbackUrl: 'https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/beta/Victoria_Rubin.vrm',
    source: 'VRoid Victoria Rubin',
    sourceUrl: 'https://vroid.pixiv.help/hc/en-us/articles/4402614652569',
    license: 'CC0 1.0 Universal',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    attribution: '(c) pixiv Inc. Victoria Rubin (CC0 1.0)',
    verified: true,
    bundled: true,
    loadingPriority: 'normal',
    cachePriority: 'normal',
    description: 'High-quality fantasy female character in elegant Victorian gothic dress with full sleeves and modest styling.'
  },
  {
    id: 'avatar_vita',
    name: 'Superhero Female',
    presentation: 'female',
    gender: 'female',
    category: 'stylized',
    style: 'superhero',
    tags: ['vroid', 'female', 'superhero', 'sci-fi', 'cyber', 'bundled'],
    emoji: '🦸‍♀️',
    thumbnail: '/avatar-previews/avatar_vita.webp',
    thumbnailPath: '/avatar-previews/avatar_vita.webp',
    url: '/avatars/Vita.vrm',
    modelPath: '/avatars/Vita.vrm',
    localUrl: '/avatars/Vita.vrm',
    fallbackUrl: 'https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/beta/Vita.vrm',
    source: 'VRoid Vita',
    sourceUrl: 'https://vroid.pixiv.help/hc/en-us/articles/4402614652569',
    license: 'CC0 1.0 Universal',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    attribution: '(c) pixiv Inc. Vita (CC0 1.0)',
    verified: true,
    bundled: true,
    loadingPriority: 'normal',
    cachePriority: 'normal',
    description: 'Original superhero-inspired female character with futuristic armor suit, fully clothed and family-friendly.'
  },

  // ─── MALE AVATARS (5) ───
  {
    id: 'avatar_c',
    name: 'Taro',
    presentation: 'male',
    gender: 'male',
    category: 'anime',
    style: 'anime',
    tags: ['vroid', 'male', 'student', 'anime', 'bundled'],
    emoji: '👨',
    thumbnail: '/avatar-previews/avatar_c.webp',
    thumbnailPath: '/avatar-previews/avatar_c.webp',
    url: '/avatars/AvatarSample_C.vrm',
    modelPath: '/avatars/AvatarSample_C.vrm',
    localUrl: '/avatars/AvatarSample_C.vrm',
    fallbackUrl: 'https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/stable/AvatarSample_C.vrm',
    source: 'VRoid Studio Sample Model',
    sourceUrl: 'https://vroid.pixiv.help/hc/en-us/articles/4402614652569',
    license: 'VRoid Sample Model Terms',
    licenseUrl: 'https://vroid.pixiv.help/hc/en-us/articles/4402614652569',
    attribution: '(c) pixiv Inc. VRoid Studio Sample Character C',
    verified: true,
    bundled: true,
    loadingPriority: 'normal',
    cachePriority: 'normal',
    description: 'VRoid anime male student character with dark blazer, collared shirt, tie, and slacks.'
  },
  {
    id: 'avatar_shino',
    name: 'Kenji',
    presentation: 'female',
    gender: 'female',
    category: 'anime',
    style: 'anime',
    tags: ['vroid', 'female', 'student', 'uniform', 'bundled'],
    emoji: '👩',
    thumbnail: '/avatar-previews/avatar_shino.webp',
    thumbnailPath: '/avatar-previews/avatar_shino.webp',
    url: '/avatars/Sendagaya_Shino.vrm',
    modelPath: '/avatars/Sendagaya_Shino.vrm',
    localUrl: '/avatars/Sendagaya_Shino.vrm',
    fallbackUrl: 'https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/beta/Sendagaya_Shino.vrm',
    source: 'VRoid Sendagaya Shino',
    sourceUrl: 'https://vroid.pixiv.help/hc/en-us/articles/4402614652569',
    license: 'CC0 1.0 Universal',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    attribution: '(c) pixiv Inc. Sendagaya Shino (CC0 1.0)',
    verified: true,
    bundled: true,
    loadingPriority: 'normal',
    cachePriority: 'normal',
    description: 'VRoid anime female student character with long dark hair and school uniform with blue bow.'
  },
  {
    id: 'avatar_fumiriya',
    name: 'Hiro',
    presentation: 'male',
    gender: 'male',
    category: 'stylized',
    style: 'modern',
    tags: ['vroid', 'male', 'stylized', 'modern', 'student', 'bundled'],
    emoji: '🧑',
    thumbnail: '/avatar-previews/avatar_fumiriya.webp',
    thumbnailPath: '/avatar-previews/avatar_fumiriya.webp',
    url: '/avatars/Sakurada_Fumiriya.vrm',
    modelPath: '/avatars/Sakurada_Fumiriya.vrm',
    localUrl: '/avatars/Sakurada_Fumiriya.vrm',
    fallbackUrl: 'https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/beta/Sakurada_Fumiriya.vrm',
    source: 'VRoid Sakurada Fumiriya',
    sourceUrl: 'https://vroid.pixiv.help/hc/en-us/articles/4402614652569',
    license: 'CC0 1.0 Universal',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    attribution: '(c) pixiv Inc. Sakurada Fumiriya (CC0 1.0)',
    verified: true,
    bundled: true,
    loadingPriority: 'normal',
    cachePriority: 'normal',
    description: 'Stylized professional male character with styled hair, collared shirt, necktie, and dark slacks.'
  },
  {
    id: 'avatar_goodknight',
    name: 'Hero',
    presentation: 'male',
    gender: 'male',
    category: 'stylized',
    style: 'hero',
    tags: ['polygonal-mind', 'male', 'hero', 'knight', 'fantasy', 'bundled'],
    emoji: '🛡️',
    thumbnail: '/avatar-previews/avatar_goodknight.webp',
    thumbnailPath: '/avatar-previews/avatar_goodknight.webp',
    url: '/avatars/GoodKnight.vrm',
    modelPath: '/avatars/GoodKnight.vrm',
    localUrl: '/avatars/GoodKnight.vrm',
    fallbackUrl: 'https://arweave.net/GssJhnk0HJsS6u3ZNN6fTk4TEL7g4AbVGoCztUgjAu0',
    source: 'Polygonal Mind 100Avatars (Avatar 202: Good Knight)',
    sourceUrl: 'https://github.com/PolygonalMind/100Avatars',
    license: 'CC0 1.0 Universal',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    attribution: 'Polygonal Mind / 100Avatars (CC0 1.0)',
    verified: true,
    bundled: true,
    loadingPriority: 'normal',
    cachePriority: 'normal',
    description: 'Original stylized fantasy adventure hero knight in armor, fully clothed and equipped.'
  },
  {
    id: 'avatar_cyberpal',
    name: 'Superhero Male',
    presentation: 'male',
    gender: 'male',
    category: 'stylized',
    style: 'superhero',
    tags: ['polygonal-mind', 'male', 'superhero', 'sci-fi', 'cyber', 'bundled'],
    emoji: '🦸‍♂️',
    thumbnail: '/avatar-previews/avatar_cyberpal.webp',
    thumbnailPath: '/avatar-previews/avatar_cyberpal.webp',
    url: '/avatars/Cyberpal.vrm',
    modelPath: '/avatars/Cyberpal.vrm',
    localUrl: '/avatars/Cyberpal.vrm',
    fallbackUrl: 'https://arweave.net/zNTLqtifNdl38MpdNXACcvSMFVu6-s7d6pJQDm7E7Us',
    source: 'Polygonal Mind 100Avatars (Avatar 208: Cyberpal)',
    sourceUrl: 'https://github.com/PolygonalMind/100Avatars',
    license: 'CC0 1.0 Universal',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    attribution: 'Polygonal Mind / 100Avatars (CC0 1.0)',
    verified: true,
    bundled: true,
    loadingPriority: 'normal',
    cachePriority: 'normal',
    description: 'Original superhero-inspired male cyber character in futuristic suit and armor, fully clothed and family-friendly.'
  }
];

export class AvatarRegistry {
  constructor() {
    /** @type {Map<string, object>} id -> AvatarDefinition */
    this._avatars = new Map();

    /** @type {Set<string>} Set of favorited avatar IDs */
    this._favorites = new Set();

    /** @type {string[]} Array of recently used avatar IDs (ordered newest to oldest) */
    this._recents = [];

    this._loadPersistedState();
    this.registerMany(INITIAL_AVATAR_DEFINITIONS);
  }

  _loadPersistedState() {
    if (typeof localStorage === 'undefined') return;
    try {
      const favs = localStorage.getItem('morphee_favorite_avatars');
      if (favs) {
        JSON.parse(favs).forEach((id) => this._favorites.add(id));
      }
      const recents = localStorage.getItem('morphee_recent_avatars');
      if (recents) {
        this._recents = JSON.parse(recents);
      }
    } catch (e) {
      console.warn('[AvatarRegistry] Could not parse localStorage preferences:', e);
    }
  }

  _savePersistedState() {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(
        'morphee_favorite_avatars',
        JSON.stringify(Array.from(this._favorites))
      );
      localStorage.setItem('morphee_recent_avatars', JSON.stringify(this._recents));
    } catch (e) {
      console.warn('[AvatarRegistry] Could not save preferences to localStorage:', e);
    }
  }

  /**
   * Register a new avatar definition into the registry.
   * @param {object} def 
   */
  register(def) {
    if (!def?.id || !def?.name) {
      console.warn('[AvatarRegistry] Invalid avatar definition ignored:', def);
      return;
    }
    const presentation = def.presentation || def.gender || 'unclassified';
    this._avatars.set(def.id, {
      id: def.id,
      name: def.name,
      presentation,
      gender: def.gender || presentation, // Backward compatibility with gender field
      category: def.category || 'anime',
      style: def.style || 'anime',
      tags: Array.isArray(def.tags) ? def.tags : [],
      emoji: def.emoji || '👤',
      thumbnail: def.thumbnail || def.thumbnailPath || null,
      thumbnailPath: def.thumbnailPath || def.thumbnail || null,
      url: def.url || def.modelPath || def.vrmUrl || '',
      modelPath: def.modelPath || def.url || def.localUrl || '',
      localUrl: def.localUrl || (def.bundled ? def.url : null),
      fallbackUrl: def.fallbackUrl || '',
      source: def.source || 'Community',
      sourceUrl: def.sourceUrl || '',
      license: def.license || 'Custom',
      licenseUrl: def.licenseUrl || '',
      attribution: def.attribution || '',
      verified: !!def.verified,
      bundled: !!def.bundled,
      loadingPriority: def.loadingPriority || 'normal',
      cachePriority: def.cachePriority || 'normal',
      description: def.description || ''
    });
  }

  registerMany(definitions) {
    if (!Array.isArray(definitions)) return;
    for (const def of definitions) {
      this.register(def);
    }
  }

  unregister(id) {
    return this._avatars.delete(id);
  }

  get(id) {
    return this._avatars.get(id) || null;
  }

  getById(id) {
    return this.get(id);
  }

  has(id) {
    return this._avatars.has(id);
  }

  getAll() {
    return Array.from(this._avatars.values());
  }

  get size() {
    return this._avatars.size;
  }

  toggleFavorite(id) {
    if (!this.has(id)) return false;
    if (this._favorites.has(id)) {
      this._favorites.delete(id);
    } else {
      this._favorites.add(id);
    }
    this._savePersistedState();
    return this._favorites.has(id);
  }

  isFavorite(id) {
    return this._favorites.has(id);
  }

  recordUsage(id) {
    if (!this.has(id)) return;
    this._recents = [id, ...this._recents.filter((r) => r !== id)].slice(0, 10);
    this._savePersistedState();
  }

  getRecents() {
    return this._recents
      .map((id) => this.get(id))
      .filter((def) => def !== null);
  }

  /**
   * Filter and search avatar definitions using metadata only.
   * Zero Three.js or WebGL memory is touched during query operations.
   *
   * @param {object} [options]
   * @param {string} [options.search] Text search against name, tags, category, style, source, description
   * @param {string} [options.presentation] 'all' | 'female' | 'male' | 'androgynous' | 'unclassified'
   * @param {string} [options.gender] Backward compatible alias for presentation
   * @param {string} [options.category] 'all' | 'anime' | 'stylized' | 'robot' | 'community'
   * @param {string} [options.style] 'all' | 'anime' | 'sci-fi' | 'toon' | 'robotic' | 'voxel'
   * @param {boolean} [options.favoritesOnly]
   * @param {string} [options.tag]
   * @returns {Array<object>} Filtered metadata records
   */
  query(options = {}) {
    const {
      search = '',
      presentation = 'all',
      gender = 'all',
      category = 'all',
      style = 'all',
      favoritesOnly = false,
      tag = ''
    } = options;

    const queryTerm = search.trim().toLowerCase();
    const tagFilter = tag.trim().toLowerCase();
    const effectivePresentation = presentation !== 'all' ? presentation : (gender !== 'all' ? gender : 'all');

    return this.getAll().filter((avatar) => {
      // 1. Favorites filter
      if (favoritesOnly && !this.isFavorite(avatar.id)) {
        return false;
      }

      // 2. Presentation / Gender filter
      if (effectivePresentation && effectivePresentation !== 'all') {
        const matchesPresentation =
          (avatar.presentation && avatar.presentation.toLowerCase() === effectivePresentation.toLowerCase()) ||
          (avatar.gender && avatar.gender.toLowerCase() === effectivePresentation.toLowerCase());
        if (!matchesPresentation) {
          return false;
        }
      }

      // 3. Category filter
      if (category && category !== 'all' && avatar.category.toLowerCase() !== category.toLowerCase()) {
        return false;
      }

      // 4. Style filter
      if (style && style !== 'all' && avatar.style.toLowerCase() !== style.toLowerCase()) {
        return false;
      }

      // 5. Tag filter
      if (tagFilter && !avatar.tags.some((t) => t.toLowerCase() === tagFilter)) {
        return false;
      }

      // 6. Search text match across name, tags, category, style, source, description
      if (queryTerm) {
        const matchesName = avatar.name.toLowerCase().includes(queryTerm);
        const matchesSource = avatar.source.toLowerCase().includes(queryTerm);
        const matchesTag = avatar.tags.some((t) => t.toLowerCase().includes(queryTerm));
        const matchesCategory = avatar.category.toLowerCase().includes(queryTerm);
        const matchesStyle = avatar.style.toLowerCase().includes(queryTerm);
        const matchesDesc = avatar.description.toLowerCase().includes(queryTerm);
        if (!matchesName && !matchesSource && !matchesTag && !matchesCategory && !matchesStyle && !matchesDesc) {
          return false;
        }
      }

      return true;
    });
  }

  /**
   * Caches a rendered thumbnail data URL for the specified avatar ID.
   * @param {string} id 
   * @param {string|null} dataUrl 
   * @returns {boolean}
   */
  setThumbnail(id, dataUrl) {
    const avatar = this._avatars.get(id);
    if (avatar) {
      avatar.thumbnail = dataUrl;
      return true;
    }
    return false;
  }

  /**
   * Gets cached thumbnail data URL for the specified avatar ID.
   * @param {string} id 
   * @returns {string|null}
   */
  getThumbnail(id) {
    return this._avatars.get(id)?.thumbnail || null;
  }
}

// Global registry singleton
export const avatarRegistry = new AvatarRegistry();
export default avatarRegistry;
