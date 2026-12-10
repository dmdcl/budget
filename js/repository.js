// Interfaz del repositorio de datos. La UI solo usa un Repository:
// firestore-repository.js lo implementa con Firestore y el modo demo
// (módulo 7) lo implementará en memoria. Montos en centavos enteros de MXN.

/**
 * @typedef {'expense' | 'income'} EntryType
 */

/**
 * @typedef {Object} Transaction
 * @property {string} id
 * @property {string} date             Fecha 'YYYY-MM-DD'.
 * @property {EntryType} type
 * @property {number} amount           Centavos, entero > 0.
 * @property {string | null} categoryId
 * @property {string} description      Hasta 200 caracteres ('' si no hay).
 * @property {string | null} accountId Cuenta (null: movimiento de antes de migrar).
 * @property {number | null} delta     +amount si es ingreso, -amount si es gasto (null antes de migrar).
 */

/**
 * @typedef {Object} Account
 * @property {string} id
 * @property {string} name
 * @property {'debit'} kind
 * @property {number} opening          Saldo inicial, centavos (puede ser negativo).
 * @property {number} balance          Saldo = opening + suma de los delta de sus movimientos.
 * @property {boolean} archived
 * @property {string | null} lastTxId  Último movimiento que movió el saldo.
 */

/**
 * @typedef {Object} Migration  Marcador users/{uid}/settings/migration.
 * @property {'none' | 'running' | 'done'} state  'none': no existe todavía.
 * @property {string} [accountId]
 * @property {number | null} [migratedCount]
 * @property {number | null} [migratedSum]
 */

/**
 * @typedef {Object} Category
 * @property {string} id
 * @property {string} name             De 1 a 40 caracteres.
 * @property {EntryType} type
 * @property {number} budget           Límite mensual en centavos, igual cada mes (0 = sin límite).
 */

/**
 * @typedef {Object} BackupData  Documentos del usuario tal como están guardados,
 *   cada uno como { id, ...campos }.
 * @property {Array<{ id: string }>} accounts
 * @property {Array<{ id: string }>} transactions
 * @property {Array<{ id: string }>} categories
 * @property {Array<{ id: string }>} settings
 */

/**
 * @typedef {Object} Repository
 * @property {(month: string, onChange: (items: Transaction[]) => void, onError: (err: Error) => void) => () => void} watchTransactions
 *   Escucha los movimientos del mes 'YYYY-MM', del más reciente al más antiguo:
 *   llama a onChange con la lista completa al inicio y tras cada cambio (de este
 *   u otro dispositivo). Devuelve la función que deja de escuchar.
 * @property {(data: Omit<Transaction, 'id' | 'delta'>) => Promise<string>} addTransaction
 *   Con accountId. Escribe el movimiento y mueve el saldo de su cuenta en un
 *   solo lote. Devuelve el id nuevo.
 * @property {(id: string, data: Omit<Transaction, 'id' | 'delta'>, previous: Transaction) => Promise<void>} updateTransaction
 *   previous: el movimiento como estaba (su delta y su cuenta). El saldo se
 *   mueve por la diferencia; si el delta guardado ya cambió, las reglas lo rechazan.
 * @property {(id: string, previous: Transaction) => Promise<void>} deleteTransaction
 * @property {(id: string, onChange: (account: Account | null) => void, onError: (err: Error) => void) => () => void} watchAccount
 * @property {(accountId: string, change: number) => Promise<void>} adjustBalance
 *   AJUSTAR SALDO: suma `change` a opening y a balance a la vez.
 * @property {(onChange: (m: Migration) => void, onError: (err: Error) => void) => () => void} watchMigration
 * @property {() => Promise<Migration>} getMigration  Leído del servidor.
 * @property {(m: { backupSha256: string }) => Promise<void>} startMigration
 *   Crea el marcador (running) y la cuenta Principal vacía en un lote.
 * @property {() => Promise<Array<{ id: string, type: EntryType, amount: number }>>} listOldTransactions
 *   Movimientos sin cuenta, leídos del servidor, ordenados por id.
 * @property {(items: Array<{ id: string, type: EntryType, amount: number }>, accountId: string) => Promise<void>} migrateTransactions
 *   Un lote (hasta 500): cada movimiento gana accountId y delta.
 * @property {(accountId: string) => Promise<{ all: number, migrated: number, sum: number }>} migrationTotals
 *   Conteos y suma de delta calculados en el servidor (consultas de agregación).
 * @property {(f: { accountId: string, opening: number, balance: number, migratedCount: number, migratedSum: number }) => Promise<void>} finishMigration
 * @property {(id: string) => Promise<Account | null>} getAccount  Leída del servidor.
 * @property {() => Promise<Category[]>} listCategories  Ordenadas por nombre.
 * @property {(data: Omit<Category, 'id'>) => Promise<string>} addCategory  Devuelve el id nuevo.
 * @property {(id: string, data: Omit<Category, 'id'>) => Promise<void>} updateCategory
 * @property {(id: string) => Promise<void>} deleteCategory
 * @property {() => Promise<BackupData>} exportData
 *   Todos los documentos del usuario, leídos del servidor (falla sin conexión),
 *   para el respaldo JSON (backup.js).
 */

export {};
