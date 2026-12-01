/* Configuración de Firebase (SDK compat, funciona en index.html y admin.html) */
const firebaseConfig = {
  apiKey: "AIzaSyAaSP_OgqG1isQKqC7qzRPbSVS_fK1Uxms",
  authDomain: "budaner-automotores.firebaseapp.com",
  projectId: "budaner-automotores",
  storageBucket: "budaner-automotores.firebasestorage.app",
  messagingSenderId: "78113782543",
  appId: "1:78113782543:web:12b4bee2d0e9bfe10cdc7a"
};

firebase.initializeApp(firebaseConfig);
const db = firebase.firestore();

// Mejora la estabilidad en redes móviles / Wi-Fi con proxies y permite caché local amplio
try {
  db.settings({
    experimentalAutoDetectLongPolling: true,
    cacheSizeBytes: firebase.firestore.CACHE_SIZE_UNLIMITED
  });
} catch (e) {
  console.warn("Firestore settings:", e);
}

// Caché persistente en IndexedDB: visitas repetidas cargan al instante sin re-descargar todas las fotos
const dbPersistenceReady = db.enablePersistence({ synchronizeTabs: true }).catch(function (err) {
  if (err && err.code !== "failed-precondition" && err.code !== "unimplemented") {
    console.warn("Firestore persistence:", err.code || err);
  }
});

/*
 * Modelo de datos:
 *  - vehicles/{id}          -> datos PÚBLICOS (los lee el catálogo).
 *  - vehicles_private/{id}  -> Precio / Costo. Solo lectura/escritura con login (ver firestore.rules).
 */
