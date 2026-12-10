// Punto de entrada de la app (budget.dirgo.cloud). Guardia de sesión: hasta
// saber el estado de la sesión solo se ve "Cargando…"; sin sesión, solo el login.
import { onUserChanged, signInWithGoogle, signOut } from './auth.js';
import { createBackup, downloadText } from './backup.js';
import { db } from './firebase.js';
import { createFirestoreRepository } from './firestore-repository.js';
import { renderMigration, startMigrationPanel, stopMigrationPanel } from './migration-panel.js';
import { setAccess, setAccount, startTransactions, stopTransactions } from './transactions.js';

const signinBtn = document.getElementById('signin-btn');
const signoutBtn = document.getElementById('signout-btn');
const signinError = document.getElementById('signin-error');
const userEmail = document.getElementById('user-email');
const backupBtn = document.getElementById('backup-btn');
const backupStatus = document.getElementById('backup-status');

// Aviso para la vista de login que debe sobrevivir al cierre de sesión.
let loginNotice = '';
// Sesión actual: { uid, repo } del usuario, o null sin sesión.
let session = null;
// Dejan de escuchar el marcador de migración y la cuenta Principal.
let unwatchMigration = null;
let unwatchAccount = null;

// Muestra solo los elementos [data-auth] del estado actual: loading | out | in.
function render(state) {
  document.querySelectorAll('[data-auth]').forEach((el) => {
    el.hidden = el.dataset.auth !== state;
  });
}

// Las reglas rechazan a quien no está en la lista de acceso: avisar y salir.
function denyAccess() {
  loginNotice = 'Cuenta no autorizada.';
  signOut();
}

onUserChanged((user) => {
  signinError.textContent = user ? '' : loginNotice;
  signinError.hidden = !signinError.textContent;
  loginNotice = '';
  userEmail.textContent = user ? user.email ?? user.uid : '';
  session = user ? { uid: user.uid, repo: createFirestoreRepository(db, user.uid) } : null;
  backupStatus.textContent = '';
  stopWatchers();
  if (session) {
    startTransactions(session.repo, { onDenied: denyAccess });
    startMigrationPanel({ repo: session.repo, uid: session.uid, exportBackup });
    watchMigration(session);
  } else {
    stopTransactions();
    stopMigrationPanel();
  }
  render(user ? 'in' : 'out');
});

function stopWatchers() {
  unwatchMigration?.();
  unwatchAccount?.();
  unwatchMigration = null;
  unwatchAccount = null;
}

// El marcador de migración decide el modo: antes de migrar (o con las reglas
// viejas en el servidor) todo es de solo lectura; al terminar, se escribe en la
// cuenta Principal y se muestra su saldo. Cambia en vivo si otro dispositivo migra.
function watchMigration({ uid, repo }) {
  unwatchMigration = repo.watchMigration((migration) => {
    if (session?.uid !== uid) return;
    renderMigration(migration.state);
    if (migration.state === 'done') {
      setAccess(migration.accountId, '');
      if (!unwatchAccount) {
        unwatchAccount = repo.watchAccount(migration.accountId, setAccount, (err) => {
          console.error(err);
          unwatchAccount = null;
        });
      }
    } else {
      setAccess(null, 'Solo lectura hasta pasar tus movimientos a cuentas (arriba).');
      setAccount(null);
    }
  }, (err) => {
    unwatchMigration = null;
    if (session?.uid !== uid) return;
    // Sin permiso para leer settings: o faltan las reglas nuevas, o la cuenta no
    // está en la lista de acceso (en ese caso la lista de movimientos cierra sesión).
    if (err?.code === 'permission-denied') {
      renderMigration('rules-missing');
      setAccess(null, 'Solo lectura: faltan las reglas nuevas en el servidor.');
      return;
    }
    console.error(err);
  });
}

// Respaldo: se arma en el navegador con datos del servidor y se descarga como
// archivo local; no se sube nada. Lo usan el botón de abajo y el panel de migración.
let exporting = false;
async function exportBackup(statusEl) {
  if (!session || exporting) return;
  const { uid, repo } = session;
  exporting = true;
  statusEl.textContent = 'Preparando el respaldo…';
  try {
    const { name, text, summary } = await createBackup(repo, uid);
    if (session?.uid !== uid) return; // Cerró sesión mientras tanto: no descargar.
    downloadText(name, text);
    statusEl.textContent =
      `Descargado: ${name} (${summary.transactions.count} movimientos). Guárdalo en un lugar seguro.`;
  } catch (err) {
    console.error(err);
    if (session?.uid === uid) {
      statusEl.textContent = 'No se pudo crear el respaldo. Revisa tu conexión e inténtalo de nuevo.';
    }
  } finally {
    exporting = false;
  }
}

backupBtn.addEventListener('click', async () => {
  backupBtn.disabled = true;
  await exportBackup(backupStatus);
  backupBtn.disabled = false;
});

signinBtn.addEventListener('click', async () => {
  signinError.hidden = true;
  loginNotice = '';
  try {
    await signInWithGoogle();
  } catch (err) {
    console.error(err);
    signinError.textContent =
      'No se pudo iniciar sesión. Revisa que el navegador permita ventanas emergentes e inténtalo de nuevo.';
    signinError.hidden = false;
  }
});

signoutBtn.addEventListener('click', () => signOut());
