-- VantPad-Server: Framework erkennen, Jobs melden, Spielerdaten synchronisieren, Tablet-Anmeldung

local adapter
local ready = false

local function pickAdapter()
    local forced = Config.Framework
    if forced and forced ~= 'auto' and VP.Adapters[forced] then return VP.Adapters[forced] end
    if VP.Adapters.esx.detect() then return VP.Adapters.esx end
    if VP.Adapters.qbcore.detect() then return VP.Adapters.qbcore end
    return VP.Adapters.standalone
end

--- Verbindungsdaten aus der server.cfg, damit der Einrichtungsassistent sie vorschlagen kann.
--- Wird nur während der Einrichtung vom VantPad-Server angenommen.
local function connectionString()
    local s = GetConvar('mysql_connection_string', '')
    if s == '' then s = GetConvar('mysql_connection_string_ghmattimysql', '') end
    return s ~= '' and s or nil
end

local function helloBody(withDb)
    return {
        framework = adapter.id,
        version = VP.version,
        serverName = GetConvar('sv_projectName', GetConvar('sv_hostname', '')),
        connectionString = withDb and connectionString() or nil,
        jobs = adapter.jobs(),
    }
end

-- ------------------------------------------------------------------ Notbetrieb
-- Ist der VantPad-Server nicht erreichbar, startet die Resource VantPad selbst (server/fallback.js) auf derselben
-- Datenbank. Das Tablet funktioniert dann weiter, nur im Spiel. Sobald der Server wieder antwortet, wird zurueckgeschaltet.

local failures = 0
local fallbackStarting = false
local fallbackBlocked = nil -- Grund, warum der Notbetrieb nicht starten kann (z. B. noch nicht eingerichtet)

local function resetTablets()
    -- Tablets melden sich beim naechsten Oeffnen neu an (andere Adresse/Sitzung)
    TriggerClientEvent('vantpad:reset', -1)
end

local blockedAt = 0
local startAttempt = 0

local function blockFallback(why)
    fallbackStarting = false
    fallbackBlocked = why
    blockedAt = GetGameTimer()
    VP.log(('^1Notbetrieb nicht moeglich: %s^7'):format(why))
end

local function startFallback(reason)
    if not Config.Fallback or VP.mode == 'fallback' or fallbackStarting then return end
    -- nach einem Fehlschlag alle 2 Minuten erneut versuchen
    if fallbackBlocked and GetGameTimer() - blockedAt < 120000 then return end
    fallbackStarting = true
    startAttempt = startAttempt + 1
    local attempt = startAttempt
    VP.log(('^3VantPad-Server nicht erreichbar (%s), starte Notbetrieb im FiveM-Server ...^7'):format(reason))
    TriggerEvent('vantpad:fb:start', { framework = adapter.id, token = VP.token, jobs = adapter.jobs() })
    -- Antwortet server/fallback.js nicht (z. B. Ladefehler in der Konsole), nicht ewig "startet" anzeigen
    SetTimeout(30000, function()
        if fallbackStarting and attempt == startAttempt then
            blockFallback('server/fallback.js antwortet nicht. Serverkonsole beim Start der Resource auf Fehler pruefen (FiveM-Server mit Node 22 noetig).')
        end
    end)
end

AddEventHandler('vantpad:fb:status', function(ok, err)
    if not fallbackStarting then return end
    fallbackStarting = false
    if ok then
        VP.mode = 'fallback'
        ready = true
        VP.setupComplete = true
        failures = 0
        resetTablets()
        VP.request('POST', '/api/fivem/hello', helloBody(false))
    else
        blockFallback(err or 'unbekannter Fehler')
    end
end)

-- ------------------------------------------------------------------ Uebertragung nach dem Notbetrieb
-- Aenderungen aus dem Notbetrieb liegen im Journal (vp_offline_journal). Ist der VantPad-Server wieder da, werden sie
-- in Paketen an ihn geschickt. Bei gleicher Datenbank markiert der Server sie nur als uebernommen.
local syncing = false
local journalPending, journalNext = {}, 0
AddEventHandler('vantpad:fb:journalRes', function(id, text)
    local cb = journalPending[id]
    if not cb then return end
    journalPending[id] = nil
    local ok, data = pcall(json.decode, text or '')
    cb(ok and data or { error = 'ungueltige Antwort' })
end)

local function readJournal(cb)
    journalNext = journalNext + 1
    local id = journalNext
    journalPending[id] = cb
    TriggerEvent('vantpad:fb:journal', id)
    SetTimeout(20000, function()
        if journalPending[id] then
            journalPending[id] = nil
            cb({ error = 'keine Antwort von server/fallback.js' })
        end
    end)
end

local function syncJournal(round)
    round = round or 1
    if syncing and round == 1 then return end
    syncing = true
    readJournal(function(j)
        if j.error or not j.entries or #j.entries == 0 then
            if j.error then VP.debug('Journal:', j.error) end
            syncing = false
            return
        end
        VP.remoteRequest('POST', '/api/fivem/offline-sync', { instance = j.instance or '', entries = j.entries }, function(status, body)
            if status ~= 200 or not body then
                VP.log(("^3Notbetrieb-Daten konnten noch nicht uebertragen werden (%s%s), neuer Versuch spaeter.^7"):format(tostring(status), body and body.error and (": " .. tostring(body.error)) or ""))
                syncing = false
                return
            end
            TriggerEvent('vantpad:fb:journalDone', json.encode({ results = body.results }))
            -- Volles Paket: weitere Eintraege folgen
            if #j.entries >= 200 and round < 50 then
                SetTimeout(1500, function() syncJournal(round + 1) end)
            else
                syncing = false
            end
        end)
    end)
end

local function backToRemote()
    VP.mode = 'remote'
    ready = true
    TriggerEvent('vantpad:fb:stop')
    resetTablets()
    VP.log(('^2Wieder mit %s verbunden, Notbetrieb beendet.^7'):format(VP.url))
    -- Kurz warten, bis der Notbetrieb seine letzten Antworten geschrieben hat
    SetTimeout(3000, function() syncJournal() end)
end

local function hello(withDb)
    -- Im Notbetrieb fragt hello immer direkt beim VantPad-Server, ob er wieder da ist
    VP.remoteRequest('POST', '/api/fivem/hello', helloBody(withDb), function(status, body)
        if status == 200 and body then
            failures = 0
            fallbackBlocked = nil
            if VP.mode == 'fallback' then
                VP.setupComplete = body.setupComplete
                return backToRemote()
            end
            if not ready then
                VP.log(('Verbunden mit %s (%s)'):format(VP.url, adapter.id))
                if not body.setupComplete then
                    VP.log('VantPad ist noch nicht eingerichtet: ' .. (body.publicUrl or VP.url) .. '/setup')
                end
            end
            ready = true
            VP.setupComplete = body.setupComplete
            -- Reste aus einem frueheren Notbetrieb (z. B. Neustart vor der Uebertragung) nachreichen
            if body.setupComplete then syncJournal() end
        elseif status == 401 then
            VP.log('^1Server-Token abgelehnt. Pruefe "set vantpad_token" in der server.cfg.^7')
        elseif VP.mode ~= 'fallback' then
            failures = failures + 1
            ready = false
            if VP.url == '' or VP.token == '' then
                startFallback('nicht konfiguriert')
            elseif failures >= Config.FallbackAfter then
                startFallback(tostring(status))
            else
                VP.log(('^3VantPad nicht erreichbar (%s). Neuer Versuch in 10 s.^7'):format(tostring(status)))
            end
        end
    end)
end

local function trackedJob(job)
    if next(Config.TrackedJobs) == nil then return true end
    for _, j in ipairs(Config.TrackedJobs) do
        if j == job then return true end
    end
    return false
end

--- Vollständiger Spielerstand. Der VantPad-Server filtert nach Berechtigung, bevor er Positionen weitergibt.
local function collectPlayers()
    local list = {}
    for _, sid in ipairs(GetPlayers()) do
        local src = tonumber(sid)
        local p = adapter.player(src)
        local license = VP.license(src)
        if p and license and p.identifier then
            local ped = GetPlayerPed(src)
            local coords = ped ~= 0 and GetEntityCoords(ped) or vector3(0.0, 0.0, 0.0)
            local hidden = not trackedJob(p.job)
            if not hidden and Config.TrackingItem then hidden = not p.hasItem(Config.TrackingItem) end
            list[#list + 1] = {
                source = src,
                license = license,
                identifier = p.identifier,
                name = p.name or GetPlayerName(src),
                job = p.job or 'unemployed',
                grade = p.grade or 0,
                onDuty = p.onDuty == true,
                x = coords.x + 0.0,
                y = coords.y + 0.0,
                z = coords.z + 0.0,
                heading = (ped ~= 0 and GetEntityHeading(ped) or 0.0) + 0.0,
                inVehicle = ped ~= 0 and GetVehiclePedIsIn(ped, false) ~= 0,
                hidden = hidden,
                groups = VP.groups(src, p),
            }
        end
    end
    return list
end

local function emit(kind, data)
    if kind == 'dropped_src' then
        local p = adapter.player(data)
        if p and p.identifier then VP.request('POST', '/api/fivem/event', { type = 'dropped', identifier = p.identifier }) end
        return
    end
    data.type = kind
    VP.request('POST', '/api/fivem/event', data)
end

CreateThread(function()
    if VP.url == '' or VP.token == '' then
        VP.log('^3Nicht konfiguriert. Trage "set vantpad_url" und "set vantpad_token" in die server.cfg ein (zeigt der Einrichtungsassistent an).^7')
    end
    -- Framework-Resources kurz Zeit zum Starten geben
    Wait(1500)
    adapter = pickAdapter()
    VP.adapter = adapter
    adapter.init()
    adapter.listen(emit)
    VP.log('Framework: ' .. adapter.id)

    hello(true)
    local last = GetGameTimer()
    while true do
        Wait(Config.SyncInterval)
        if ready then
            VP.request('POST', '/api/fivem/players', { players = collectPlayers(), emd = VP.emdSnapshot() }, function(status, body)
                if VP.mode == 'remote' and (status == 0 or status >= 500) then
                    ready = false
                    last = 0 -- sofort neu pruefen
                end
                if body then VP.runCommands(body.commands) end
            end)
        end
        -- verbunden: alle 5 Minuten neu melden (neue Jobs/Raenge); getrennt: alle 10 s; Notbetrieb: alle 30 s pruefen, ob der Server zurueck ist
        local interval = (VP.mode == 'fallback' and 30000) or (ready and 300000) or 10000
        if GetGameTimer() - last > interval then
            last = GetGameTimer()
            hello(not VP.setupComplete)
            -- Neue Jobs/Raenge auch an den Notbetrieb melden
            if VP.mode == 'fallback' then VP.request('POST', '/api/fivem/hello', helloBody(false)) end
        end
    end
end)

-- Tablet: Einmal-Anmeldelink erzeugen. Der Client fragt an, der Server prüft den Spieler selbst.
local lastRequest = {}
RegisterNetEvent('vantpad:requestLogin', function()
    local src = source
    if lastRequest[src] and GetGameTimer() - lastRequest[src] < 2000 then return end
    lastRequest[src] = GetGameTimer()
    if not ready then
        local why = fallbackStarting and 'VantPad startet den Notbetrieb, bitte gleich erneut versuchen.' or 'VantPad ist nicht erreichbar.'
        if fallbackBlocked then why = 'VantPad ist nicht erreichbar. Notbetrieb nicht moeglich: ' .. fallbackBlocked end
        TriggerClientEvent('vantpad:login', src, nil, why)
        return
    end
    local p = adapter.player(src)
    local license = VP.license(src)
    if not p or not license then
        TriggerClientEvent('vantpad:login', src, nil, 'Kein Charakter geladen.')
        return
    end
    VP.request('POST', '/api/fivem/login-token', { license = license, identifier = p.identifier, groups = VP.groups(src, p) }, function(status, body)
        if status == 200 and body and body.token then
            local url
            if VP.mode == 'fallback' then
                -- Oberflaeche aus der Resource, Anfragen laufen ueber den Client zum Notbetrieb
                url = ('https://cfx-nui-%s/web/index.html#/ingame?t=%s'):format(GetCurrentResourceName(), body.token)
            else
                url = VP.url .. '/ingame?t=' .. body.token
            end
            TriggerClientEvent('vantpad:login', src, url, nil)
        else
            TriggerClientEvent('vantpad:login', src, nil, 'Anmeldung fehlgeschlagen.')
        end
    end)
end)

-- /vantpad: Konto. Noch nicht registriert → Registrierungstoken; registriert → Benutzername (und auf Wunsch Token für ein neues Passwort)
local lastAccount = {}
RegisterNetEvent('vantpad:account', function(action)
    local src = source
    if lastAccount[src] and GetGameTimer() - lastAccount[src] < 3000 then
        TriggerClientEvent('vantpad:account', src, { error = 'Bitte einen Moment warten.' })
        return
    end
    lastAccount[src] = GetGameTimer()
    if not ready then
        TriggerClientEvent('vantpad:account', src, { error = 'VantPad ist gerade nicht erreichbar.' })
        return
    end
    local license = VP.license(src)
    if not license then
        TriggerClientEvent('vantpad:account', src, { error = 'Keine FiveM-Lizenz gefunden.' })
        return
    end
    local p = adapter.player(src)
    VP.request('POST', '/api/fivem/account', { license = license, action = action == 'reset' and 'reset' or 'info', groups = p and VP.groups(src, p) or nil }, function(status, body)
        if status == 200 and body then
            if VP.mode == 'fallback' then body.url = nil end
            TriggerClientEvent('vantpad:account', src, body)
        else
            TriggerClientEvent('vantpad:account', src, { error = (body and body.error) or 'Konto konnte nicht abgerufen werden.' })
        end
    end)
end)

AddEventHandler('playerDropped', function()
    lastRequest[source] = nil
    lastAccount[source] = nil
    lastPanic[source] = nil
end)

-- ------------------------------------------------------------------ Leitstelle / Livemap

local identToSrc = {}

--- Befehle vom VantPad-Server (Hinweis, Wegpunkt) an die passenden Spieler weitergeben.
function VP.runCommands(list)
    if type(list) ~= 'table' or #list == 0 then return end
    identToSrc = {}
    for _, sid in ipairs(GetPlayers()) do
        local p = adapter.player(tonumber(sid))
        if p and p.identifier then identToSrc[p.identifier] = tonumber(sid) end
    end
    for _, c in ipairs(list) do
        local src = identToSrc[c.identifier]
        if src then
            if c.type == 'notify' then
                TriggerClientEvent('vantpad:notify', src, c.title, c.text)
            elseif c.type == 'waypoint' then
                TriggerClientEvent('vantpad:waypoint', src, c.x, c.y, c.label)
            elseif c.type == 'setjob' then
                -- Einstellen, Befördern, Entlassen aus dem Tablet: über das Framework, damit alle Scripts es mitbekommen
                if adapter.setJob then adapter.setJob(src, c.job, tonumber(c.grade) or 0) end
            elseif c.type == 'radio' then
                TriggerClientEvent('vantpad:radio', src, c.frequency)
            elseif c.type == 'resolveModels' then
                TriggerClientEvent('vantpad:resolveModels', src, c.hashes)
            end
        end
    end
end

local function identifierOf(src)
    local p = adapter and adapter.player(src)
    return p and p.identifier or nil
end

--- Einsatz aus einem anderen Script erstellen.
--- exports.vantpad:createDispatch({ jobs = { 'police' }, message = 'Ladendiebstahl', coords = vector3(...), anon = true, source = src })
local function createDispatch(data, cb)
    if type(data) ~= 'table' or not data.message or not data.jobs then
        if cb then cb(false, 'jobs und message sind Pflicht') end
        return
    end
    local body = { jobs = data.jobs, message = tostring(data.message), description = data.description, postal = data.postal, anon = data.anon == true }
    if data.coords then
        body.x = data.coords.x + 0.0
        body.y = data.coords.y + 0.0
    end
    if data.source then
        body.identifier = identifierOf(data.source)
        body.name = GetPlayerName(data.source)
    end
    VP.request('POST', '/api/fivem/dispatch', body, function(status, res)
        if res then VP.runCommands(res.commands) end
        if cb then cb(status == 200, status == 200 and res.id or (res and res.error)) end
    end)
end
exports('createDispatch', createDispatch)

--- Temporären Marker setzen (z. B. Sperrzone). exports.vantpad:addMarker({ name = 'Sperrzone', coords = vector3(...), radius = 150, hours = 2, job = 'police' })
exports('addMarker', function(data)
    if type(data) ~= 'table' or not data.name or not data.coords then return end
    VP.request('POST', '/api/fivem/marker', {
        name = tostring(data.name),
        description = data.description,
        job = data.job,
        type = data.type or 'circle',
        x = data.coords.x + 0.0,
        y = data.coords.y + 0.0,
        radius = data.radius,
        color = data.color,
        hours = data.hours or 24,
    })
end)

-- Notruf-Befehl für Spieler: /notruf police Text …
if Config.EmergencyCommand then
    RegisterCommand(Config.EmergencyCommand, function(src, args)
        if src == 0 then return end
        local job = args[1]
        local text = table.concat(args, ' ', 2)
        if not job or text == '' then
            TriggerClientEvent('vantpad:notify', src, 'Notruf', ('Benutzung: /%s %s <Text>'):format(Config.EmergencyCommand, table.concat(Config.EmergencyJobs, '|')))
            return
        end
        local allowed = false
        for _, j in ipairs(Config.EmergencyJobs) do if j == job then allowed = true end end
        if not allowed then
            TriggerClientEvent('vantpad:notify', src, 'Notruf', 'Unbekannter Empfänger.')
            return
        end
        local ped = GetPlayerPed(src)
        -- Für Jobs mit Emergency-Dispatch-Leitstelle zusätzlich dort als Notruf (Config.EmergencyDispatchForward)
        VP.emdEmergency(job, text:sub(1, 200), GetEntityCoords(ped))
        createDispatch({ jobs = { job }, message = text:sub(1, 200), coords = GetEntityCoords(ped), source = src }, function(ok)
            TriggerClientEvent('vantpad:notify', src, 'Notruf', ok and 'Dein Notruf wurde übermittelt.' or 'Notruf konnte nicht übermittelt werden.')
        end)
    end, false)
end

-- Panikknopf (Befehl + Taste im Client)
local lastPanic = {}
RegisterNetEvent('vantpad:panic', function()
    local src = source
    if lastPanic[src] and GetGameTimer() - lastPanic[src] < 30000 then return end
    lastPanic[src] = GetGameTimer()
    local ident = identifierOf(src)
    if not ident then return end
    VP.request('POST', '/api/fivem/panic', { identifier = ident }, function(status, res)
        if res then VP.runCommands(res.commands) end
        if status ~= 200 then TriggerClientEvent('vantpad:notify', src, 'Panikknopf', (res and res.error) or 'Nicht ausgelöst.') end
    end)
end)

-- Konsolenbefehl zur Kontrolle
RegisterCommand('vantpad_status', function(src)
    if src ~= 0 then return end
    VP.log(('URL: %s | Token: %s | Framework: %s | Verbunden: %s | Betrieb: %s%s'):format(
        VP.url ~= '' and VP.url or '(leer)', VP.token ~= '' and 'gesetzt' or '(leer)', adapter and adapter.id or '?', tostring(ready),
        VP.mode == 'fallback' and 'Notbetrieb (im FiveM-Server)' or 'VantPad-Server', fallbackBlocked and (' | Notbetrieb nicht moeglich: ' .. fallbackBlocked) or ''))
end, true)

-- ------------------------------------------------------------------ Fahrzeugmodelle (Add-ons)
-- Der VantPad-Server kennt nur Grundspiel-Fahrzeuge. Unbekannte Hashes schlägt ein Client nach
-- (GetDisplayNameFromVehicleModel / GetLabelText) und meldet Name und Bezeichnung zurück.
RegisterNetEvent('vantpad:modelsResolved', function(models)
    if type(models) ~= 'table' or #models == 0 or #models > 200 then return end
    local clean = {}
    for _, m in ipairs(models) do
        if type(m) == 'table' and tonumber(m.hash) and type(m.name) == 'string' and #m.name > 0 and #m.name <= 64 then
            clean[#clean + 1] = {
                hash = math.floor(tonumber(m.hash)),
                name = m.name,
                label = type(m.label) == 'string' and m.label:sub(1, 100) or nil,
                manufacturer = type(m.manufacturer) == 'string' and m.manufacturer:sub(1, 100) or nil,
                classId = tonumber(m.classId),
            }
        end
    end
    if #clean > 0 then VP.request('POST', '/api/fivem/vehicle-models', { models = clean }, function() end) end
end)
