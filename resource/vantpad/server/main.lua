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

local function hello(withDb)
    VP.request('POST', '/api/fivem/hello', {
        framework = adapter.id,
        version = VP.version,
        serverName = GetConvar('sv_projectName', GetConvar('sv_hostname', '')),
        connectionString = withDb and connectionString() or nil,
        jobs = adapter.jobs(),
    }, function(status, body)
        if status == 200 and body then
            if not ready then
                VP.log(('Verbunden mit %s (%s)'):format(VP.url, adapter.id))
                if not body.setupComplete then
                    VP.log('VantPad ist noch nicht eingerichtet: ' .. (body.publicUrl or VP.url) .. '/setup')
                end
            end
            ready = true
            VP.setupComplete = body.setupComplete
        elseif status == 401 then
            VP.log('^1Server-Token abgelehnt. Prüfe "set vantpad_token" in der server.cfg.^7')
        else
            VP.log(('^3VantPad nicht erreichbar (%s). Neuer Versuch in 30 s.^7'):format(tostring(status)))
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
    adapter.init()
    adapter.listen(emit)
    VP.log('Framework: ' .. adapter.id)

    hello(true)
    local last = GetGameTimer()
    while true do
        Wait(Config.SyncInterval)
        if ready then
            VP.request('POST', '/api/fivem/players', { players = collectPlayers() }, function(status, body)
                if status == 0 or status >= 500 then ready = false end
                if body then VP.runCommands(body.commands) end
            end)
        end
        -- alle 5 Minuten neu melden (neue Jobs/Ränge), bei Verbindungsverlust alle 30 s
        local interval = ready and 300000 or 30000
        if GetGameTimer() - last > interval then
            last = GetGameTimer()
            hello(not VP.setupComplete)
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
        TriggerClientEvent('vantpad:login', src, nil, 'VantPad ist nicht erreichbar.')
        return
    end
    local p = adapter.player(src)
    local license = VP.license(src)
    if not p or not license then
        TriggerClientEvent('vantpad:login', src, nil, 'Kein Charakter geladen.')
        return
    end
    VP.request('POST', '/api/fivem/login-token', { license = license, identifier = p.identifier }, function(status, body)
        if status == 200 and body and body.token then
            TriggerClientEvent('vantpad:login', src, VP.url .. '/ingame?t=' .. body.token, nil)
        else
            TriggerClientEvent('vantpad:login', src, nil, 'Anmeldung fehlgeschlagen.')
        end
    end)
end)

AddEventHandler('playerDropped', function()
    lastRequest[source] = nil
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
    VP.log(('URL: %s | Token: %s | Framework: %s | Verbunden: %s'):format(VP.url ~= '' and VP.url or '(leer)', VP.token ~= '' and 'gesetzt' or '(leer)', adapter and adapter.id or '?', tostring(ready)))
end, true)
