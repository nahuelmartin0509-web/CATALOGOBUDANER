/*
 * Catálogo público: carga progresiva, resistente y con caché local persistente.
 * Solo lee la colección pública "vehicles".
 *
 * Estrategia en 3 niveles para máxima velocidad y cero falsos "sin stock":
 *   1) Caché local instantánea (IndexedDB): visitas repetidas muestran el catálogo al instante.
 *   2) Primer lote rápido (8 unidades): en primera visita muestra las primeras 8 unidades
 *      mucho más rápido sin esperar a descargar todas las fotos de toda la colección.
 *   3) Sincronización completa en tiempo real con reintentos automáticos y protección
 *      contra snapshots vacíos provenientes de caché o cortes momentáneos de red.
 */
(function () {
  let unsubscribeFull = null;
  let retryTimer = null;
  let watchdogTimer = null;
  let retryCount = 0;
  let hasAnyData = false;
  let fullSyncedFromServer = false;

  const MAX_RETRIES = 4;
  const FAST_BATCH_SIZE = 8;
  const WATCHDOG_MS = 15000;

  function mapDocs(snap) {
    return snap.docs.map(function (d) {
      return normalizeVehicle(d.id, d.data());
    });
  }

  function clearWatchdog() {
    if (watchdogTimer) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
  }

  function cleanupListener() {
    clearWatchdog();
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (unsubscribeFull) {
      try { unsubscribeFull(); } catch (e) {}
      unsubscribeFull = null;
    }
  }

  async function waitPersistenceBriefly() {
    if (typeof dbPersistenceReady === "undefined") return;
    try {
      await Promise.race([
        dbPersistenceReady,
        new Promise(function (res) { setTimeout(res, 800); })
      ]);
    } catch (e) {}
  }

  // Nivel 1: intenta leer de caché local para pintado inmediato
  async function loadFromCacheFirst() {
    try {
      const snap = await db.collection("vehicles").get({ source: "cache" });
      if (snap && snap.docs && snap.docs.length > 0 && !fullSyncedFromServer) {
        hasAnyData = true;
        setVehicles(mapDocs(snap), "", { partial: true });
        return true;
      }
    } catch (e) {
      // Sin caché previa disponible (primera visita o incógnito)
    }
    return false;
  }

  // Nivel 2: en primera visita sin caché, trae primero las 8 unidades más recientes
  async function loadFastInitialBatch() {
    if (hasAnyData || fullSyncedFromServer) return;
    try {
      let snap = null;
      try {
        snap = await db.collection("vehicles").orderBy("createdAt", "desc").limit(FAST_BATCH_SIZE).get({ source: "server" });
      } catch (e) {
        snap = null;
      }
      // Si algún documento antiguo no tenía createdAt o la consulta devolvió vacío, probamos limit directo
      if (!snap || snap.empty) {
        snap = await db.collection("vehicles").limit(FAST_BATCH_SIZE).get({ source: "server" });
      }
      if (snap && snap.docs && snap.docs.length > 0 && !fullSyncedFromServer) {
        hasAnyData = true;
        setVehicles(mapDocs(snap), "", { partial: true });
      }
    } catch (e) {
      // Si falla el lote rápido, el listener completo con reintentos se encargará
      console.warn("Fast batch fallback:", e && e.code ? e.code : e);
    }
  }

  // Nivel 3: suscripción completa con protección contra caché vacía y reintentos automáticos
  function attachFullRealtimeListener() {
    cleanupListener();

    // Si tras 15s no llegó ningún dato (ej. usuario sin internet o stream trabado), forzamos verificación directa
    if (!hasAnyData) {
      watchdogTimer = setTimeout(function () {
        if (hasAnyData || fullSyncedFromServer) return;
        db.collection("vehicles").get({ source: "server" })
          .then(function (snap) {
            if (fullSyncedFromServer) return;
            fullSyncedFromServer = true;
            hasAnyData = !snap.empty;
            setVehicles(mapDocs(snap), "", { partial: false });
          })
          .catch(function (err) {
            if (!hasAnyData) handleLoadError(err);
          });
      }, WATCHDOG_MS);
    }

    unsubscribeFull = db.collection("vehicles").onSnapshot(
      { includeMetadataChanges: true },
      function (snap) {
        const fromCache = Boolean(snap.metadata && snap.metadata.fromCache);

        // PROTECCIÓN CRÍTICA: nunca mostrar "sin stock" por una caché local vacía aún no sincronizada
        if (snap.empty && fromCache) {
          return;
        }

        clearWatchdog();

        // Si el servidor devuelve vacío, verificamos una vez de forma directa antes de mostrar 0 stock
        if (snap.empty && !fromCache) {
          db.collection("vehicles").get({ source: "server" })
            .then(function (verifySnap) {
              fullSyncedFromServer = true;
              retryCount = 0;
              if (verifySnap && !verifySnap.empty) {
                hasAnyData = true;
                setVehicles(mapDocs(verifySnap), "", { partial: false });
              } else {
                setVehicles([], "", { partial: false });
              }
            })
            .catch(function (err) {
              handleLoadError(err);
            });
          return;
        }

        // Si ya tenemos datos de caché o de servidor válidos:
        hasAnyData = true;
        if (!fromCache) {
          fullSyncedFromServer = true;
          retryCount = 0;
        }
        setVehicles(mapDocs(snap), "", { partial: fromCache && !fullSyncedFromServer });
      },
      function (err) {
        handleLoadError(err);
      }
    );
  }

  function handleLoadError(err) {
    console.error("Firestore catalog error:", err);
    cleanupListener();

    if (retryCount < MAX_RETRIES) {
      const delayMs = 2000 * Math.pow(2, retryCount); // 2s, 4s, 8s, 16s
      retryCount++;
      retryTimer = setTimeout(function () {
        attachFullRealtimeListener();
      }, delayMs);
      return;
    }

    // Si ya mostramos vehículos (de caché o lote rápido), NO los borramos por un corte temporal
    if (hasAnyData) {
      setVehicles(VEHICLES, "", { partial: false });
      return;
    }

    // Último intento directo por get() antes de mostrar error de conexión
    db.collection("vehicles").get({ source: "server" })
      .then(function (snap) {
        fullSyncedFromServer = true;
        hasAnyData = !snap.empty;
        setVehicles(mapDocs(snap), "", { partial: false });
      })
      .catch(function () {
        setVehicles([], "No pudimos conectar con el catálogo. Revisá tu conexión e intentá nuevamente.", { partial: false });
      });
  }

  async function startCatalogSync(isManualRetry) {
    if (isManualRetry) {
      retryCount = 0;
      fullSyncedFromServer = false;
      if (typeof resetLoadingState === "function") resetLoadingState();
    }

    await waitPersistenceBriefly();

    const gotCache = await loadFromCacheFirst();
    if (!gotCache) {
      // Trae las primeras 8 unidades rápido (máx. 6s de espera para no demorar el listener completo)
      await Promise.race([
        loadFastInitialBatch(),
        new Promise(function (res) { setTimeout(res, 6000); })
      ]);
    }
    attachFullRealtimeListener();
  }

  window.reloadCatalog = function () {
    startCatalogSync(true);
  };

  document.addEventListener("DOMContentLoaded", function () {
    startCatalogSync(false);
  });
})();
