'use strict';

// Everything drawn from the provider catalogue: the cards to choose from, the
// guided steps, and the fields each provider needs.
const VPN = (() => {
  const { h, icon } = UI;

  // The words come from the catalogue. The icon only repeats them.
  const PORT_ICONS = {
    auto: ['check-circle', 'ok'], static: ['check-circle', 'ok'], ephemeral: ['clock', 'warn'], none: ['alert-triangle', 'warn'],
  };
  const PORT_TYPES = [
    ['ephemeral', 'A 7-day port', 'You replace it every time it runs out.'],
    ['static', 'A port on a static IP', 'A paid extra. The port does not run out.'],
    ['later', 'No port yet', 'Seeding is slower until you add one from the dashboard.'],
  ];

  const list = (items) => h('ul', { class: 'plain-list' }, items.map((text) => h('li', {}, text)));
  const isPort = (field) => ['forwardedPort', 'forwardedPortExpires'].includes(field.choice);

  function providerCard(provider, { checked, checkedDate, inUse = false }) {
    const id = `provider-${provider.id}`;
    const [name, tone] = PORT_ICONS[provider.pfType];
    return h('div', { class: 'provider' },
      h('label', { class: 'card', for: id },
        h('input', {
          type: 'radio', id, name: 'provider', value: provider.id, checked, dataset: { error: 'provider-error' }, 'aria-labelledby': `${id}-name`, 'aria-describedby': `provider-error ${id}-about`,
        }),
        h('span', { class: 'card-title', id: `${id}-name` }, provider.displayName, inUse ? ' (in use now)' : ''),
        h('span', { class: 'card-body', id: `${id}-about` },
          h('span', { class: 'card-line' }, icon(name, tone), h('strong', {}, provider.pfPlainWords)),
          h('span', { class: 'card-line' }, provider.summary),
          h('span', { class: 'card-line' }, h('strong', {}, 'Price: '), provider.priceNote),
          h('span', { class: 'card-line' }, h('strong', {}, 'Worth knowing: '), provider.caveatHeadline))),
      h('details', {},
        h('summary', {}, 'More about ', provider.displayName),
        h('h3', {}, 'Drawbacks'), list(provider.caveats),
        h('h3', {}, 'Privacy'), list(provider.privacyEvidence),
        h('p', { class: 'hint' }, `Checked in ${checkedDate}. Prices and policies may have changed since.`)));
  }

  /** Numbered steps, each with a link when there is a page to open. */
  function steps(provider, wanted = () => true) {
    return provider.setupSteps.filter((s) => !s.after && wanted(s)).map((s) => h('li', {}, s.text,
      s.url ? h('p', {}, h('a', { class: 'button', href: s.url, target: '_blank', rel: 'noreferrer' }, s.linkLabel, h('span', { class: 'visually-hidden' }, ' (opens in your browser)'))) : null));
  }

  /** One labelled field, with its hint, its error and a Show button if secret. */
  function vpnField(field, { prefix, value = '', hint = field.hint, optional = false }) {
    const id = `${prefix}-${field.choice}`;
    const attributes = {
      id, name: id, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'none', 'aria-describedby': `${id}-hint ${id}-error`, dataset: { choice: field.choice },
    };
    if (field.secret) attributes.type = 'password';
    else if (field.validate === 'date') Object.assign(attributes, { type: 'date', class: 'short' });
    else attributes.type = 'text';
    if (field.validate === 'port') Object.assign(attributes, { inputmode: 'numeric', class: 'short' });
    const input = h('input', attributes);
    input.value = value; // not an attribute, so resetting the form clears it
    return h('div', { class: 'field', dataset: { field: field.choice } },
      h('label', { for: id }, field.label, optional ? ' (optional)' : ''),
      h('p', { class: 'hint', id: `${id}-hint` }, hint),
      h('p', { class: 'field-error', id: `${id}-error`, hidden: true }),
      field.secret ? h('div', { class: 'input-row' }, input, h('button', {
        type: 'button', class: 'button', 'aria-pressed': 'false', dataset: { reveal: id },
      }, 'Show', h('span', { class: 'visually-hidden' }, ` ${field.label.toLowerCase()}`))) : input);
  }

  /** Which kind of port a Windscribe customer has. Decides which fields show. */
  function portTypeChoice({ prefix, value, canWait }) {
    return h('fieldset', { class: 'cards port-type' },
      h('legend', {}, 'Which kind of port do you have?'),
      PORT_TYPES.filter(([type]) => canWait || type !== 'later').map(([type, title, text]) => h('label', { class: 'card', for: `${prefix}-port-${type}` },
        h('input', { type: 'radio', id: `${prefix}-port-${type}`, name: `${prefix}-port-type`, value: type, checked: type === value }),
        h('span', { class: 'card-title' }, title),
        h('span', { class: 'card-text' }, text))));
  }

  const serverFields = (provider, { prefix, values }) => provider.serverFields.map((f) => vpnField(f, { prefix, value: (values[f.choice] ?? '').replaceAll(',', ', ') }));

  function portFields(provider, { prefix, values, portType, canWait }) {
    return [
      provider.pfType === 'ephemeral' ? portTypeChoice({ prefix, value: portType ?? 'ephemeral', canWait }) : null,
      ...provider.credentialFields.filter(isPort).map((f) => vpnField(f, { prefix, value: values[f.choice] ?? '' })),
    ].filter(Boolean);
  }

  /** Fields for setting a provider up from nothing. */
  function newFields(provider, { prefix, values = {}, portType, demo = false }) {
    const signIn = provider.credentialFields.filter((f) => !isPort(f));
    const places = serverFields(provider, { prefix, values });
    return [
      ...signIn.map((f) => vpnField(f, {
        prefix, value: values[f.choice] ?? '', optional: !f.required, hint: demo ? `${f.hint} You can leave this empty in the demo.` : f.hint,
      })),
      ...(provider.needsEnteredPort ? portFields(provider, { prefix, values, portType, canWait: true }) : []),
      ...(provider.showServerFields ? places : [h('details', {}, h('summary', {}, 'Advanced: choose where the VPN connects'), places)]),
    ];
  }

  /** Fields for changing the provider in use. Sign-in details start out empty. */
  function editFields(provider, { prefix, values }) {
    const usesKey = provider.credentialFields.some((f) => f.choice === 'wireguardPrivateKey');
    const signIn = provider.credentialFields.filter((f) => !isPort(f));
    return [
      ...signIn.map((f) => vpnField(f, {
        prefix,
        // An optional value is dropped along with the key it belonged to.
        hint: f.required ? `${f.hint} Leave empty to keep the one you have.`
          : 'Leave empty to keep the one you have. With a new private key, leave it empty only if the new file has none.',
      })),
      usesKey && signIn.length > 1 ? h('p', { class: 'hint' }, 'A new private key needs the other values from the same config file too.') : null,
      ...serverFields(provider, { prefix, values }),
    ].filter(Boolean);
  }

  /** Show only the port fields that suit the chosen kind of port. */
  function updatePortFields(container) {
    const chosen = container.querySelector('.port-type input:checked')?.value;
    if (!chosen) return;
    for (const field of container.querySelectorAll('[data-field]')) {
      if (field.dataset.field === 'forwardedPort') field.hidden = chosen === 'later';
      if (field.dataset.field === 'forwardedPortExpires') field.hidden = chosen !== 'ephemeral';
    }
  }

  /** What was typed, in the shape the main process expects. */
  function read(container, provider, noPortAccepted = false) {
    const fields = {};
    for (const input of container.querySelectorAll('[data-choice]')) fields[input.dataset.choice] = input.value;
    return {
      provider: provider.id, fields, portType: container.querySelector('.port-type input:checked')?.value ?? (provider.pfType === 'ephemeral' ? 'later' : null), noPortAccepted,
    };
  }

  return {
    PORT_ICONS, providerCard, steps, vpnField, newFields, editFields, portFields, updatePortFields, read,
  };
})();
