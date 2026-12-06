import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindPopupBackdrop, mountSettingsEntry, mountWandEntry, openSettingsEntry } from '../ui/settings_entry.js';

function makeDocument(...ids) {
    function createElement(tag = 'div') {
        return {
            tag, children: [], className: '', style: {}, attrs: {}, listeners: {},
            append(...children) { this.children.push(...children); },
            appendChild(child) { this.append(child); },
            setAttribute(name, value) { this.attrs[name] = value; },
            addEventListener(name, listener) { this.listeners[name] = listener; },
            querySelector(selector) {
                const classes = selector.slice(1).split('.');
                return this.children.find(child => classes.every(name => child.className.split(' ').includes(name))) ?? null;
            },
            getClientRects() { return this.style.display === 'none' ? [] : [{}]; },
            scrollIntoView() { this.scrolled = true; },
            focus() { this.focused = true; },
            click() { this.children.at(-1).className = 'inline-drawer-icon up'; this.clicks = (this.clicks ?? 0) + 1; },
        };
    }
    const roots = ids.map(id => Object.assign(createElement(), { id }));
    function find(elements, id) {
        for (const element of elements) {
            if (element.id === id) return element;
            const nested = find(element.children, id);
            if (nested) return nested;
        }
        return null;
    }
    return { getElementById: id => find(roots, id), createElement };
}

test('menu cleaner can discover the named LoreRouter drawer and move its settings together', () => {
    const doc = makeDocument('extensions_settings', 'extensions_settings2', 'cleaner_column');
    const panel = {};
    let mounted;
    assert.equal(mountSettingsEntry(doc, content => { mounted = content; return panel; }), panel);
    const nativeColumn = doc.getElementById('extensions_settings2');
    const drawer = nativeColumn.children.find(child => child.querySelector('.inline-drawer-header'));
    assert.equal(drawer.id, 'lorerouter_extension_container');
    assert.equal(drawer.className, 'inline-drawer');
    const header = drawer.querySelector('.inline-drawer-header');
    assert.equal(header.tag, 'div');
    assert.equal(header.attrs.role, 'button');
    assert.equal(header.children[0].textContent, 'LoreRouter 语义世界书');
    assert.equal(header.attrs['aria-controls'], mounted.id);
    assert.equal(drawer.querySelector('.inline-drawer-content'), mounted);
    assert.equal(mounted.style.display, 'none');

    doc.getElementById('cleaner_column').appendChild(nativeColumn.children.pop());
    assert.equal(mountSettingsEntry(doc, () => assert.fail('the moved drawer is still mounted')), null);
    assert.equal(openSettingsEntry(doc), true);
    assert.equal(openSettingsEntry(doc), true);
    assert.equal(header.clicks, 1);
    assert.equal(header.focused, true);
    drawer.style.display = 'none';
    assert.equal(openSettingsEntry(doc), false);
});

test('the native extension row and the wand both launch the same panel', () => {
    const doc = makeDocument('extensions_settings2', 'extensionsMenu');
    let launches = 0;
    const launch = () => { launches++; };
    mountSettingsEntry(doc, () => null, launch);
    mountWandEntry(doc, launch);
    mountWandEntry(doc, launch);
    const header = doc.getElementById('lorerouter_extension_container').querySelector('.inline-drawer-header');
    const menu = doc.getElementById('extensionsMenu');
    assert.equal(menu.children.length, 1);
    assert.equal(header.attrs['aria-haspopup'], 'dialog');
    header.listeners.click({ stopPropagation() {} });
    menu.children[0].children[0].listeners.keydown({ key: 'Enter', stopPropagation() {}, preventDefault() {} });
    assert.equal(launches, 2);
});

test('mounts in the first extension column when it is the only column', () => {
    const doc = makeDocument('extensions_settings');
    mountSettingsEntry(doc, () => ({ }));
    assert.equal(doc.getElementById('extensions_settings').children.length, 1);
    assert.equal(mountSettingsEntry(makeDocument(), () => assert.fail('there is no host drawer')), null);
});

test('dismisses only a complete primary tap outside the popup panel', () => {
    const dlg = makeDocument().createElement('dialog');
    let dismissals = 0;
    dlg.getBoundingClientRect = () => ({ left: 15, top: 48, right: 375, bottom: 795 });
    dlg.close = () => { dismissals++; };
    bindPopupBackdrop(dlg);
    const outside = { target: dlg, clientX: 200, clientY: 825, button: 0 };
    const inside = { target: {}, clientX: 200, clientY: 235, button: 0 };

    dlg.listeners.pointerdown(inside);
    dlg.listeners.click(outside);
    dlg.listeners.pointerdown(outside);
    dlg.listeners.click({ ...inside, target: dlg });
    dlg.listeners.pointerdown({ ...outside, button: 2 });
    dlg.listeners.click(outside);
    dlg.listeners.pointerdown(outside);
    dlg.listeners.pointercancel();
    dlg.listeners.click(outside);
    assert.equal(dismissals, 0);

    dlg.listeners.pointerdown(outside);
    dlg.listeners.click(outside);
    dlg.listeners.click(outside);
    assert.equal(dismissals, 1);
});
