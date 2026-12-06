const ENTRY_ID = 'lorerouter_extension_container';

export function bindPopupBackdrop(dialog) {
    let pressedOutside = false;
    function isOutside(event) {
        if (event.target !== dialog) return false;
        const { left, right, top, bottom } = dialog.getBoundingClientRect();
        return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
    }
    dialog.addEventListener('pointerdown', event => {
        pressedOutside = event.button === 0 && isOutside(event);
    });
    dialog.addEventListener('pointercancel', () => { pressedOutside = false; });
    dialog.addEventListener('click', event => {
        const shouldClose = pressedOutside && isOutside(event);
        pressedOutside = false;
        if (shouldClose) dialog.close();
    });
}

export function mountSettingsEntry(doc, mountPanel, launch) {
    const target = doc.getElementById('extensions_settings2') || doc.getElementById('extensions_settings');
    if (!target || doc.getElementById(ENTRY_ID)) return null;

    // Native drawer markup lets the host and Menu Cleaner identify and move this entry as one unit.
    const drawer = doc.createElement('div');
    drawer.id = ENTRY_ID;
    drawer.className = 'inline-drawer';

    const header = doc.createElement('div');
    header.className = 'inline-drawer-toggle inline-drawer-header interactable';
    header.setAttribute('role', 'button');
    header.tabIndex = 0;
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
    if (launch) {
        header.setAttribute('aria-haspopup', 'dialog');
        header.addEventListener('click', event => {
            event.stopPropagation();
            launch();
        });
        header.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            event.stopPropagation();
            launch();
        });
    }

    const panel = mountPanel(content);
    target.appendChild(drawer);
    return panel;
}

export function mountWandEntry(doc, launch) {
    const target = doc.getElementById('extensionsMenu');
    if (!target || doc.getElementById('lorerouter-wand')) return;
    const wrapper = doc.createElement('div');
    wrapper.id = 'lorerouter-wand';
    wrapper.className = 'extension_container';
    const action = doc.createElement('div');
    action.className = 'list-group-item flex-container flexGap5 interactable';
    action.setAttribute('role', 'button');
    action.tabIndex = 0;
    const icon = doc.createElement('i');
    icon.className = 'fa-solid fa-book-open';
    icon.setAttribute('aria-hidden', 'true');
    const label = doc.createElement('span');
    label.textContent = 'LoreRouter 语义世界书';
    action.append(icon, label);
    action.addEventListener('click', launch);
    action.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        launch();
    });
    wrapper.append(action);
    target.append(wrapper);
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
