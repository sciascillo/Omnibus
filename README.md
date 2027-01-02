# Omnibus

Un'unica applicazione Windows modulare che compone **OmniAi**, **OmniChat** e
**Omnibook** in una sola finestra: un solo installer autoaggiornante, moduli
aggiornabili separatamente tramite le release GitHub delle rispettive repo,
senza reinstallare l'app e senza perdere le sessioni.

![Omnibus — modulo OmniAi, interfaccia restilizzata](assets/screenshot.png)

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
Omnibook), inclusa nel pacchetto modulo e aggiornabile con esso. Anche ogni
**servizio** ha la sua icona ufficiale (Muse, Gemini, ChatGPT, Claude,
Perplexity, Grok, Midjourney, ElevenLabs, Suno, Telegram, WhatsApp, Facebook,
Messenger), visibile in sidebar, nelle intestazioni dei gruppi e nelle testate
dei pannelli.

L'interfaccia è stata **restilizzata** (v0.2.0) su design system scuro:
barra titolo integrata con ricerca globale, rail moduli con badge non letti,
sidebar con gruppi servizio collassabili, caselle card, divisori con grip e
barra di stato con riepilogo reale del modulo.

Ogni **casella** (pannello) può avere un **colore proprio**: bordo, testata
tinta, titolo e anello icona nel colore scelto, così si riconosce a colpo
d'occhio quale account è dove. Si imposta dal pulsante ● nella testata del
pannello o col tasto destro sul nome (palette, colore personalizzato o
«Rimuovi colore») ed è il colore dell'account: lo segue in qualunque casella
e resta salvato al riavvio.

Gli **account nella sidebar si riordinano trascinandoli** (v0.2.2) dentro il
loro gruppo servizio, oppure con Alt+↑/↓ da tastiera: l'ordine resta salvato
al cambio modulo, al riavvio e nel backup. La modale **Aggiungi account**
mantiene la bozza per modulo (servizio, nome, URL e colore, anche
personalizzato) se cambi sessione o la chiudi senza creare: si azzera solo
dopo la creazione dell'account, e il colore scelto viene applicato subito a
casella e pallino in sidebar.

La **grandezza delle finestre interne** si regola trascinando i divisori tra
le caselle: verticale nel layout a 2, a croce nel layout a 4. Le proporzioni
si salvano per modulo e layout; doppio click sul divisore per tornare 50/50.

I pannelli si presentano ai servizi con un'identità **Chrome pulita e
coerente** (user-agent ridotto senza token app/Electron e client hints
`Sec-CH-UA` allineati alla versione Chromium reale): WhatsApp Web non mostra
più la pagina «aggiorna Chrome» e il login col QR avviene nella pagina
ufficiale. **Eccezione mirata per il login Google** (v0.2.1): Google rifiuta
un browser che si dichiara Chrome mentre gli altri segnali sono
Chromium/Electron («questo browser o questa app potrebbero non essere
sicuri»), quindi solo sugli host di accesso Google (`accounts.google.com`,
`accounts.youtube.com` e domini regionali) i pannelli e i popup OAuth
presentano l'user-agent Electron originale senza riscrivere i client hints;
su tutti gli altri host resta l'identità Chrome pulita. Al primo avvio della
0.2.1 vengono rimossi una tantum, per account, i soli cookie degli host di
accesso Google lasciati da un tentativo rifiutato, senza toccare le sessioni
dei servizi. Le richieste **passkey automatiche** all'apertura dei pannelli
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
- colore casella/account (pulsante ● in testata o tasto destro sul nome),
  rinomina/modifica, ricerca account;
- divisori trascinabili tra pannelli con proporzioni salvate per modulo/layout;
- **broadcast** prompt nei pannelli AI visibili (OmniAi);
- **migrazione agenti** con import scheda (.md/.txt/.json, character card,
  SOUL.md), prompt copiabile ed export/import workspace JSON senza sessioni
  né password (OmniAi);
- badge non letti dal titolo pagina (OmniChat, Omnibook).

## Backup: spostarsi senza rifare i login

Dalla vista **Moduli e impostazioni → Backup Omnibus**:

- **Esporta backup…** crea `omnibus-backup-AAAA-MM-GG.zip` con account,
  configurazione, **sessioni di login**, moduli scaricati e impostazioni
  (le cache rigenerabili sono escluse).
- **Importa backup…** valida lo zip, chiede conferma, salva una **copia di
  sicurezza automatica** dei dati attuali accanto alla cartella dati,
  sostituisce account e sessioni e riavvia Omnibus per completare il
  ripristino.

⚠ Il backup contiene le sessioni di login: **trattalo come una password**,
non condividerlo e non caricarlo su servizi pubblici. Sullo stesso PC e
utente Windows i login sopravvivono integralmente; su un PC o utente diverso
account e configurazione si portano dietro di sicuro, ma alcuni login basati
su cookie cifrati da Windows (tipicamente Google/Facebook) potrebbero
richiedere un nuovo accesso.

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
npm test         # test moduli, identità/passkey, backup, colori/divisori, ordine/bozza
npm run dist:win # installer Windows (artifact, senza pubblicazione)
```

Struttura: `src/main.js` (core), `src/core/modules.js` (registro, validazione,
aggiornamento moduli), `src/core/identity.js` (identità Chrome pulita dei
pannelli), `src/core/passkey-guard.js` + `src/guest-preload.js` (stop ai
prompt passkey automatici), `src/core/backup.js` (export/import backup con
ripristino allo startup), `src/core/ui-state.js` (colori casella e
proporzioni divisori), `src/core/zip.js` (zip senza dipendenze native),
`src/renderer/` (UI), `modules/<id>/module.json` (moduli base inclusi),
`scripts/pack-module.js` (impacchettamento per le release modulo).

Licenza MIT.

## Code signing policy

Free code signing provided by SignPath.io, certificate by SignPath Foundation.

Omnibus è software open source con licenza [MIT](LICENSE). Gli installer
Windows delle release ufficiali sono costruiti automaticamente da GitHub
Actions dal codice di questa repository e firmati tramite SignPath
Foundation dopo approvazione manuale del manutentore.

- Autore, revisore e approvatore delle release: **sciascillo**
- Repository e build: https://github.com/sciascillo/Omnibus
- Dettagli e procedura: [`docs/SIGNING.md`](docs/SIGNING.md)

## Licenza

MIT — vedi [`LICENSE`](LICENSE).
