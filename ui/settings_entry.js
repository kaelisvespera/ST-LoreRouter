const ENTRY_ID = 'lorerouter_extension_container';

export function mountSettingsEntry(doc, mountPanel) {
    const target = doc.getElementById('extensions_settings2') || doc.getElementById('extensions_settings');
    if (!target || doc.getElementById(ENTRY_ID)) return null;

    // Native drawer markup lets the host and Menu Cleaner identify and move this entry as one unit.
    const drawer = doc.createElement('div');
    drawer.id = ENTRY_ID;
    drawer.className = 'inline-drawer';

    const header = doc.createElement('button');
    header.type = 'button';
    header.className = 'inline-drawer-toggle inline-drawer-header';
    const title = doc.createElement('b');
    title.textContent = 'LoreRouter 语义世界书';
    const icon = doc.createElement('span');
    icon.className = 'inline-drawer-icon fa-solid fa-circle-chevron-down down';
    icon.setAttribute('aria-hidden', 'true');
    header.append(title, icon);

    const content = doc.createElement('div');
    content.id = 'lorerouter_extension_settings';
    content.className = 'inline-drawer-content';
    content.style.display = 'none';
    header.setAttribute('aria-controls', content.id);
    drawer.append(header, content);

    const panel = mountPanel(content);
    target.appendChild(drawer);
    return panel;
}

export function openSettingsEntry(doc) {
    const drawer = doc.getElementById(ENTRY_ID);
    if (!drawer?.getClientRects().length || doc.defaultView?.getComputedStyle(drawer).visibility === 'hidden') return false;
    const header = drawer.querySelector('.inline-drawer-header');
    if (!header) return false;
    if (header.querySelector('.inline-drawer-icon.down')) header.click();
    drawer.scrollIntoView({ block: 'nearest' });
    header.focus({ preventScroll: true });
    return true;
}
