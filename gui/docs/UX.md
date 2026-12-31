# UX rationale and acceptance checklist

Why the desktop app is designed the way it is, and how far each rule is met.
It describes the code as it stands and is not a list of planned work. The
project is not maintained, so gaps listed here may never be closed.

## How to read it

**Status**

- **Done:** in the code, with a test or source you can point to.
- **Partial:** in the code with a known gap, or it needs a check by a person
  that has not been recorded.
- **Not done:** missing.

**How checked**

- *Test:* the name of an automated test in `gui/test/`, run by `npm test`.
- *Source:* confirmed by reading the code. No test would catch a regression.
- *Manual:* needs a person using the app. No manual run is recorded here.

The tests in `ui.test.js` read the HTML, CSS and scripts as text. They do not
open a window, click anything or measure a rendered page.

File names are relative to `gui/src/`. Screen names are the `data-view` values
in `renderer/index.html`.

## Nielsen's 10 heuristics

| Theory | Rule | Where | How checked | Status |
|---|---|---|---|---|
| 1. Visibility of system status | Always show what is happening and what state things are in. | `progress` screen stages; `dashboard` verdict and app rows, refreshed every 15 seconds; `main/stages.js` | Test: *install writes settings, starts the apps and reports each stage* | Done |
| 2. Match with the real world | Lead with everyday words ("Downloads", "VPN protection"). Real app names come second. | `core/config.js` (`plainName`, `outcome`), `core/errors.js` | Test: *main wording avoids technical terms* | Done |
| 3. User control and freedom | Offer a way back, and a way to stop long work. | Back and Cancel buttons; Change links on `review`; Cancel while downloading, and while starting a first install | Test: *install can be cancelled while downloading or starting, and runs one at a time* | Partial: no undo for a finished change other than restoring a backup, and the protection check cannot be cancelled |
| 4. Consistency and standards | One button style per role, one status vocabulary, native controls. | `renderer/styles.css`; `STATUS` in `renderer/ui.js` | Test: *each screen has one heading and at most one main button at a time* | Done |
| 5. Error prevention | Check before acting. | `check` screen; `main/validate.js`; folder and port checks in `main/backend.js` | Tests: *computer check blocks until Docker is ready*; *install protects folders that hold other files*; *a busy port is explained before anything is written* | Done |
| 6. Recognition rather than recall | Show choices and current values so nothing has to be remembered. | `services` cards, `review` list, prefilled places on `vpn`, provider cards on `providers` | Source | Done |
| 7. Flexibility and efficiency | Defaults for most people, detail for those who want it. | Presets and "Choose myself" on `services`; Advanced sections on `connect` and `location` | Test: *presets* (contents only) | Partial: no shortcuts of its own, and port, network access and data folder cannot be changed after installing |
| 8. Aesthetic and minimalist design | One purpose and one main action per screen. | All screens | Test: *each screen has one heading and at most one main button at a time* | Partial: `dashboard` is dense when many apps are installed |
| 9. Recognise, diagnose and recover from errors | Say what happened, why, and give one button that helps. | `core/errors.js`, `main/problems.js`, `problemBox` in `renderer/ui.js` | Tests: *translateError: …* (one per rule); *a failed start is explained, hides secrets and can be retried* | Done |
| 10. Help and documentation | Put help where it is needed. | Hints beside fields, steps on `connect`, `port` and `done`, "What to try" lists | Source | Partial: no help screen or link to the README. One message mentions the README without linking to it |

## Reducing effort

| Theory | Rule | Where | How checked | Status |
|---|---|---|---|---|
| Progressive disclosure | Hide what most people do not need until they ask. | Advanced sections; technical log and details; the app list appears only for "Choose myself" | Source | Done |
| Hick's law | Few choices at each decision. | Two download modes on `mode`; four options on `services`; six, best fit first, on `providers` and `seedbox-providers`; one main button per screen | Test: *each screen has one heading and at most one main button at a time* | Partial: `dashboard` shows up to three buttons per app plus up to nine tasks, and six provider cards need scrolling |
| Miller's law | Break long work into small groups. | Eight numbered steps in either download mode; stages on `progress` | Test: *the wizard has every step* | Done |
| Tesler's law | The app takes on the complexity it can. | Generates the internal key, detects time zone and user ids, creates folders, writes `.env`: `core/env.js`, `core/install.js` | Tests: *defaultsForPlatform*; *generateApiKey*; *writeInstall creates the marker, templates, .env and folders* | Partial: qBittorrent's permanent password, indexer choice and player sign-in are left to the user; connecting the apps is automated with a per-step report |
| Goal-gradient effect | Show progress towards the end. | "Step 1 of 8", progress bar and ticks in the step list; stages and download count on `progress` | Tests: *the wizard has every step*; *install writes settings, starts the apps and reports each stage* | Partial: the download count relies on Docker's output wording and has only been tested with simulated output |
| Peak-end rule | End on a clear, truthful result. | `done`: outcome, what was checked, temporary sign-in, remaining steps | Test: *protection is only claimed when the downloads page also opens* (wording only) | Partial: ends with manual qBittorrent steps the app cannot do or check |

## Forms (GOV.UK patterns)

| Theory | Rule | Where | How checked | Status |
|---|---|---|---|---|
| Labels | Every field has a visible label, never only a placeholder. | All forms | Test: *every form control has a label with words in it* | Done |
| Hints | Help sits beside the field and is linked to it for assistive technology. | `aria-describedby` in `renderer/index.html` | Test: *ids are unique and every reference to one exists* | Done |
| Error summary | List problems at the top, move focus there, and link to each field. | `showFormErrors` in `renderer/ui.js` | Test: *page structure supports assistive technology* | Partial: the page title does not gain "Error:", and `location` reports one problem at a time |
| Error beside the field | Repeat the same words next to the field. | `setFieldError` in `renderer/ui.js` | Source | Done |
| Plain-language errors | Say how to fix it, without codes or blame. | `core/env.js`, `core/errors.js`, `main/problems.js` | Tests: *validateWireGuardKey*; *translateError: …* | Done |

## Accessibility (WCAG 2.2 AA)

This is a design target, not a claim of conformance. No audit has been done.

| Theory | Rule | Where | How checked | Status |
|---|---|---|---|---|
| Contrast (1.4.3, 1.4.11) | Text at least 4.5:1; control edges and focus rings at least 3:1. | Colour pairs in `renderer/styles.css` | Test: *colours have enough contrast in both schemes* (listed pairs, not a rendered page) | Done |
| Focus visible (2.4.7) | A 3px outline on every control. | `:focus-visible` in `renderer/styles.css` | Test: *styles cover target size, focus, motion and colour scheme* | Done |
| Focus not obscured (2.4.11) | Nothing covers the focused control. | No sticky or fixed elements in `renderer/styles.css` | Source; Manual | Partial: not checked in a running window |
| Target size (2.5.8) | Aim for 44px. The AA minimum is 24px. | Buttons, fields, cards, summaries and labels in `renderer/styles.css` | Test: *styles cover target size, focus, motion and colour scheme* | Done. Checkbox and radio squares are about 22px, but their 44px labels also work as the target |
| Keyboard (2.1.1, 2.1.2) | Everything works without a mouse, and focus is never lost. | Native controls, skip link, focus moves to each new heading, busy buttons stay focusable | Test: *page structure supports assistive technology* (structure only); Manual | Partial: no recorded keyboard run-through |
| Reflow and zoom (1.4.4, 1.4.10) | Usable at 320px wide and at 200% zoom, with no sideways scrolling. | Flexible grid, wrapping rows and the 48rem breakpoint in `renderer/styles.css`; zoom in the View menu in `main/main.js` | Manual | Partial: designed for it, not measured. The window cannot be made narrower than 860px, so small widths are reached by zooming |
| Reduced motion | No animation when the system asks for less. | `prefers-reduced-motion` in `renderer/styles.css` | Test: *styles cover target size, focus, motion and colour scheme* | Done |
| Colour not alone (1.4.1) | Every status has words and an icon shape. | `core/health.js`, `statusRow` in `renderer/ui.js` | Test: *status words* | Done |
| Dark scheme | Follow the system, with the same contrast. | `prefers-color-scheme` in `renderer/styles.css` | Test: *colours have enough contrast in both schemes* | Done |
| Status messages (4.1.3) | Announce changes without moving focus. | `announce`, `role="status"`, `aria-live` | Test: *page structure supports assistive technology* (presence only); Manual | Partial: never tried with a screen reader |
| Auto-updating content (2.2.2) | Let people pause updates. | The 15-second refresh on `dashboard` redraws only when something changed and restores focus | Source | Partial: no pause control |

## Preventing and recovering from mistakes

| Theory | Rule | Where | How checked | Status |
|---|---|---|---|---|
| Review before committing | Show every choice, each with a Change link, before installing. | `review` | Source | Done |
| Confirm destruction | Deleting needs a choice, a warning naming the folders, and a ticked box. | `uninstall`; `main/validate.js` | Test: *requests with the wrong shape are refused*; Source | Done |
| Stop before deleting | If the apps cannot be stopped, delete nothing. | `uninstall` in `main/backend.js` | Test: *uninstall stops the apps first and deletes nothing if that fails* | Done |
| Stay inside the folder | Never delete outside the install folder, or in one the app did not create. | `core/install.js` | Tests: *uninstall refuses folders it does not manage*; *uninstall never deletes outside the install folder* | Done |
| Retry safely | Running setup again keeps secrets and files. | `core/install.js` | Test: *running again keeps secrets, additions and the creation date* | Done |
| Warn before closing | Closing during a change asks first. | Window close handler in `main/main.js` | Source | Done |
| Restore from a backup | Put saved settings back. | `restore` screen; `restoreBackup` in `core/install.js` | Test: *restoreBackup puts settings back and keeps a safety copy* | Done: current settings are backed up first, so a restore can be undone |

## Choosing a VPN provider

| Theory | Rule | Where | How checked | Status |
|---|---|---|---|---|
| No nudging | No provider is chosen in advance, unless the user chose it before. The order is by fit for seeding, and the screen says so. | `providers` | Tests: *no provider is chosen in advance and the no-port warning has a tick box*; *every catalogue link opens, and the window gets providers best first* | Done |
| Drawbacks in view | Price, incoming connections and the main drawback show on the card. The rest is under "More about". | `providerCard` in `renderer/vpn.js`; `caveatHeadline` in `core/providers.js` | Test: *provider cards show names, incoming connections and drawbacks from the catalogue* | Partial: facts were checked in December 2026 and will age. The date is shown |
| Informed consent | With no incoming connections, a box must be ticked before continuing. | `connect`; `vpnProblems` in `main/vpn.js` | Test: *providers without incoming connections need an acknowledgement* | Done |
| Ask only what is needed | Each provider shows its own fields and steps. | `newFields`, `editFields` in `renderer/vpn.js` | Tests: *VPN fields have labels, linked hints and errors, and hide secrets*; *VPN details are checked per provider, in the words of each label* | Done |
| Honest about ports | Never call an entered port open or tested. | `main/protection.js`, `portStatus` in `main/vpn.js` | Test: *every provider can be installed, and only claims what was checked* | Done |
| Warn in time | Show the days left on a port, and warn from two days before its last day. | `dashboard` | Tests: *the days left on a port and its warning*; *a forwarded port can be replaced without touching the sign-in* | Partial: only while the app is open |
| Safe switching | Review first, copy the old settings, and change nothing if refused or cancelled. | `confirm-provider`; `changeProvider` in `main/backend.js` | Test: *switching provider backs up first and refusals change nothing* | Partial: going back is done by hand |

## Trust

| Theory | Rule | Where | How checked | Status |
|---|---|---|---|---|
| Private by default | App pages open only on this computer unless the user opts in, with a warning. | `core/env.js`; `location` and `review` | Test: *defaultsForPlatform* | Done |
| Honest about risk | Nightly update checks (Watchtower, which only reports) are never in a preset, and the Docker access they need is explained. | `services`, `review`, `core/config.js` | Tests: *core services are always on and only socket apps warn about Docker access*; *presets* | Done |
| Back up before updating | Copy settings first, and stop if the copy is incomplete unless the user goes ahead. | `update` in `main/backend.js` | Test: *later changes keep the key and run in a safe order* (the backup exists; the stop on an incomplete copy is not tested) | Partial: apps keep running during the backup, so files may change while being copied. Changing provider copies `.env` only. Other changes make no backup |
| Keep or delete, clearly | Keeping files is the default. Say what will stay. | `uninstall` | Tests: *uninstall keeping data allows a later install to resume*; *uninstall deleting data leaves files it did not create* | Done |
| Label the demo | Never let sample data look real. | Banner outside the screens in `renderer/index.html`; `main/demo.js`, `core/mock.js` | Tests: *demo banner is on every screen*; *every demo result is labelled*; *demo mode touches neither Docker nor the disk* | Done |
| Never claim unproven protection | Say "protected" only when the VPN is healthy, a port is forwarded or entered, and qBittorrent is running and its page opens. Without port forwarding, say seeding is limited. In seedbox mode never say protected at all: say downloads happen on the seedbox and whether copying home is confirmed. | `verifyInstall` in `core/install.js`, `main/protection.js` | Tests: *verifyInstall verdicts*; *protection is only claimed when the downloads page also opens*; *seedbox install writes templates, key and identity, and never claims VPN protection* | Partial: tested with simulated Docker only. After an install or change it looks for ways around the VPN (*a leak is never called protected*), but it does not compare public IP addresses |
| Keep secrets hidden | Remove keys and passwords from logs and errors. | `redactSecrets` in `core/env.js` | Tests: *redactSecrets hides values and assignments*; *readInstall never returns secrets* | Done |
| Promise nothing | No wording that offers support or updates. | Footer in `renderer/index.html` | Test: *wording makes no promise of support* | Done |

## Known gaps

- **No real end-to-end test.** Docker, all six VPN providers, all six seedbox
  providers, `ssh` and the apps are simulated in the tests. A full install,
  update and uninstall has not been run against a live stack, a real VPN
  account, a real seedbox or a real Plex server.
- **No screen-reader testing**, and no testing with disabled people.
- **No usability testing.** The choices above rest on published principles, not
  on watching people use the app.
- **No tests in a rendered window.** Reflow, zoom, keyboard order and focus have
  not been measured.
- **qBittorrent's first sign-in is partly manual.** The app shows the temporary
  password, then lists settings to change by hand. The tick boxes are reminders:
  they are not saved or checked.
- **Connecting the \*arr apps is automated but unproven live.** The wiring
  runs against simulated app APIs in tests. Against real apps it reports each
  step from the API response, and anything it cannot do (indexers, player
  sign-in, Seerr) is labelled manual. See
  [Wiring the apps together](../../README.md#wiring-the-apps-together).
- **No mode switching.** Moving between VPN mode and seedbox mode means
  uninstalling while keeping downloads and settings, then setting up again.
- **Seedbox identity is trust-on-first-use.** The connection test records the
  host key and shows its fingerprint; comparing it with the provider's is left
  to the user.
- **Some settings are fixed after installing.** Changing the port, network access
  or data folder means editing `.env` by hand.
- **English only.**
- **Installers are not signed**, so the first thing people may see is a warning
  from their operating system.
