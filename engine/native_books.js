function namesOf(value) {
    return (Array.isArray(value) ? value : [value]).filter(name => typeof name === 'string' && name.trim());
}

function activeBooks(worldInfoMod, ctx) {
    const settings = worldInfoMod?.world_info;
    const character = ctx?.characters?.[ctx.characterId];
    const avatar = character?.avatar ?? character?.data?.avatar;
    const characterFile = typeof avatar === 'string' ? avatar.replace(/\.[^/.]+$/, '') : undefined;
    const extra = characterFile && settings?.charLore?.find(entry => entry.name === characterFile)?.extraBooks;
    const byName = new Map();
    const bySource = {
        global: worldInfoMod?.selected_world_info ?? ctx?.chatWorldInfo?.globalSelection ?? settings?.globalSelect,
        character: character?.data?.extensions?.world ?? character?.extensions?.world,
        auxiliary: extra,
        chat: ctx?.chatMetadata?.[worldInfoMod?.METADATA_KEY ?? 'world_info'],
        persona: ctx?.powerUserSettings?.persona_description_lorebook,
    };
    for (const [source, value] of Object.entries(bySource)) {
        for (const name of new Set(namesOf(value))) {
            if (!byName.has(name)) byName.set(name, []);
            byName.get(name).push(source);
        }
    }
    return byName;
}

function catalogNames(worldInfoMod, ctx) {
    const names = namesOf(worldInfoMod?.world_names);
    return names.length ? names : namesOf(ctx?.getWorldInfoNames?.());
}

export async function listNativeWorldbooks(worldInfoMod, ctx, { refresh = false } = {}) {
    let names = catalogNames(worldInfoMod, ctx);
    const host = typeof ctx?.updateWorldInfoList === 'function' ? ctx : worldInfoMod;
    if ((refresh || names.length === 0) && typeof host?.updateWorldInfoList === 'function') {
        try {
            await host.updateWorldInfoList();
            names = catalogNames(worldInfoMod, ctx);
        } catch (error) {
            if (!names.length && !activeBooks(worldInfoMod, ctx).size) throw error;
        }
    }

    const active = activeBooks(worldInfoMod, ctx);
    return [...new Set([...names, ...active.keys()])]
        .map(name => ({ name, active: active.has(name), sources: active.get(name) ?? [] }))
        .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
}
