# Omnibus

Un'unica applicazione Windows modulare che compone **OmniAi**, **OmniChat** e
**Omnibook** in una sola finestra: un solo installer autoaggiornante, moduli
aggiornabili separatamente tramite le release GitHub delle rispettive repo,
senza reinstallare l'app e senza perdere le sessioni.

![Omnibus — modulo OmniAi](assets/screenshot.png)

![Omnibus — vista Moduli e impostazioni](assets/screenshot-modules.png)

## I moduli

| Modulo | Servizi | Repo sorgente |
| --- | --- | --- |
| **OmniAi** | Muse, Gemini, ChatGPT, Claude, Perplexity, Grok, Midjourney, ElevenLabs, Suno (+ servizio personalizzato) | [sciascillo/OmniAi](https://github.com/sciascillo/OmniAi) |
| **OmniChat** | Telegram, WhatsApp (account personali, niente bot) | [sciascillo/OmniChat](https://github.com/sciascillo/OmniChat) |
| **Omnibook** | Facebook, Messenger (vista messaggi `facebook.com/messages`) | [sciascillo/Omnibook](https://github.com/sciascillo/Omnibook) |

A sinistra la barra dei moduli, accanto la sidebar account del modulo attivo
(raggruppata per servizio), al centro i pannelli **1 / 2 / 4**. Ogni account
vive in un profilo Electron isolato e persistente
(`persist:omnibus-<modulo>-<account>`): cookie e sessioni non si mescolano mai,
e il login avviene solo nelle pagine ufficiali dei servizi, dentro i pannelli.
Omnibus non vede e non salva le password.

Nella barra a sinistra ogni modulo ha la sua **icona vera** (OmniAi, OmniChat,
Omnibook), inclusa nel pacchetto modulo e aggiornabile con esso.

I pannelli si presentano ai servizi con un'identità **Chrome pulita e
coerente** (user-agent ridotto senza token app/Electron e client hints
`Sec-CH-UA` allineati alla versione Chromium reale): WhatsApp Web non mostra
più la pagina «aggiorna Chrome» e il login col QR avviene nella pagina
ufficiale. Le richieste **passkey automatiche** all'apertura dei pannelli
(conditional mediation, es. la finestra PIN di Windows Hello innescata da
Meta/WhatsApp) vengono rifiutate in silenzio; una richiesta passkey esplicita
da click dell'utente passa normalmente, e login con QR, codice o password
non sono toccati.

Funzioni del core, attivate dai feature flag del modulo:

- menu tasto destro nei pannelli: taglia/copia/incolla, copia link/immagine,
  **«Invia selezione a pannello» anche tra moduli diversi**;
- download dai pannelli direttamente nella cartella **Download** di Windows,
  senza sovrascrivere omonimi, con avviso e azioni «Mostra nella cartella» /
  «Apri Download»;
- colore account (tasto destro sul nome), rinomina/modifica, ricerca account;
- **broadcast** prompt nei pannelli AI visibili (OmniAi);
- **migrazione agenti** con import scheda (.md/.txt/.json, character card,
  SOUL.md), prompt copiabile ed export/import workspace JSON senza sessioni
  né password (OmniAi);
- badge non letti dal titolo pagina (OmniChat, Omnibook).

## Aggiornamenti modulari

I moduli sono **dichiarativi**: `module.json` (servizi, URL, colori, icone,
feature flag) + file icona. Omnibus non esegue codice scaricato.

- I moduli base sono **inclusi nell'installer**: al primo avvio funziona tutto
  anche offline.
- All'avvio, ogni 6 ore e a richiesta dalla vista **Moduli**, il core interroga
  le release GitHub di `sciascillo/OmniAi`, `sciascillo/OmniChat` e
  `sciascillo/Omnibook` cercando gli asset
  `omnibus-module-<id>.json` (manifesto) e
  `omnibus-module-<id>-<versione>.zip` (pacchetto).
- Se una repo non ha ancora pacchetti modulo (solo installer standalone), la
  vista Moduli lo dice onestamente: «Nessun aggiornamento modulo disponibile».
- Un aggiornamento viene scaricato solo da `github.com/sciascillo`, verificato
  con **sha256**, validato nello schema, protetto da path-traversal e installato
  in modo atomico in `%APPDATA%\Omnibus\modules\<id>\<versione>\`. Se il modulo
  aggiornato non valida o non carica, Omnibus **ripristina automaticamente** la
  versione precedente. Le sessioni vivono fuori dai moduli: nessun logout.
- Il controllo automatico si può disattivare dalla vista Moduli; da lì si può
  anche forzare il controllo o ripristinare manualmente la versione precedente.

## Aggiornamento del core

Il core si autoaggiorna via **electron-updater** dalle release di
`sciascillo/Omnibus` (controllo all'avvio e ogni 6 ore, download in background,
proposta di riavvio; altrimenti installazione alla chiusura). Serve un
aggiornamento del core solo per cambi di Electron/Chromium o nuove funzioni di
sistema: i moduli dichiarano `minCoreVersion` e vengono rifiutati con un
messaggio chiaro se richiedono un core più nuovo.

## Pubblicare un aggiornamento modulo

Nella repo del modulo (es. OmniAi), una tantum:

1. copia `modules/omniai/` di questo progetto in `omnibus-module/`
   (definizione + icone) e da lì in poi modificala in quella repo;
2. copia [`docs/module-release-workflow.yml`](docs/module-release-workflow.yml)
   in `.github/workflows/omnibus-module.yml` e imposta `MODULE_ID`.

Al tag `v*` — lo stesso che pubblica l'installer standalone — il workflow
impacchetta il modulo e aggiunge alla release i due asset
`omnibus-module-<id>-<versione>.zip` e `omnibus-module-<id>.json`, con nomi
distinti: il flusso installer esistente non viene toccato. In locale lo stesso
pacchetto si genera con:

```bash
node scripts/pack-module.js --module modules/omniai --out dist-module --notes "Novità…"
```

## Installazione e nota SmartScreen

Scarica `Omnibus-Setup-<versione>.exe` dall'ultima release e installalo
(scelta della cartella inclusa). L'installer non è firmato con un certificato
commerciale: al primo avvio Windows SmartScreen può mostrare «Windows ha
protetto il PC» — scegli **Ulteriori informazioni → Esegui comunque**. Gli
aggiornamenti successivi (core e moduli) arrivano da soli da GitHub.

## Sviluppo

```bash
npm install
npm start        # avvio in sviluppo
npm test         # test logica moduli (versioni, manifesto, hash, rollback, traversal)
npm run dist:win # installer Windows (artifact, senza pubblicazione)
```

Struttura: `src/main.js` (core), `src/core/modules.js` (registro, validazione,
aggiornamento moduli), `src/core/identity.js` (identità Chrome pulita dei
pannelli), `src/core/passkey-guard.js` + `src/guest-preload.js` (stop ai
prompt passkey automatici), `src/core/zip.js` (zip senza dipendenze native),
`src/renderer/` (UI), `modules/<id>/module.json` (moduli base inclusi),
`scripts/pack-module.js` (impacchettamento per le release modulo).

Licenza MIT.
