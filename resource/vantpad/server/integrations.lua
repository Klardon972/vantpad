-- Anbindungen an andere Scripts. Alles nur über deren offizielle Schnittstellen (Exports/Ereignisse),
-- deren Code bleibt unverändert. Jede Anbindung schaltet sich ab, wenn das Script nicht läuft.

local function started(res)
    return res and res ~= false and GetResourceState(res) == 'started'
end

-- ------------------------------------------------------------------ Emergency Dispatch (LoveRP)
-- Besetzte Fahrzeuge (Funkrufname, Status, Funkkanal, Einsatz) und Leitstellen über die Server-Exports
-- mannedvehicles / mannedcontrol. Wird mit jedem Spielerstand an VantPad geschickt (Livemap, Leitstelle).

local lastTypes = 0

--- Stand für den Spielerstand; nil = Emergency Dispatch läuft nicht.
function VP.emdSnapshot()
    local res = Config.EmergencyDispatch
    if not started(res) then return nil end
    local okV, vehicles = pcall(function() return exports[res]:mannedvehicles() end)
    local okC, control = pcall(function() return exports[res]:mannedcontrol() end)
    local out = { units = {}, control = {} }
    if okV and type(vehicles) == 'table' then
        for _, v in pairs(vehicles) do
            if type(v) == 'table' and tonumber(v.source) and v.value then
                out.units[#out.units + 1] = {
                    source = math.floor(tonumber(v.source)),
                    callsign = tostring(v.value),
                    vehicleType = v.type and tostring(v.type) or nil,
                    job = v.job and tostring(v.job) or nil,
                    status = v.status ~= nil and tostring(v.status) or nil,
                    radioMode = v.funkart and tostring(v.funkart) or nil,
                    radioChannel = v.funkkanal ~= nil and tostring(v.funkkanal) or nil,
                    dispatch = v.dispatch ~= nil and tostring(v.dispatch) or nil,
                    department = v.department and tostring(v.department) or nil,
                }
            end
            if #out.units >= 1000 then break end
        end
    end
    if okC and type(control) == 'table' then
        for _, c in pairs(control) do
            if type(c) == 'table' and tonumber(c.source) then
                out.control[#out.control + 1] = {
                    source = math.floor(tonumber(c.source)),
                    job = (c.Job or c.job) and tostring(c.Job or c.job) or nil,
                    radioChannel = c.funkkanal ~= nil and tostring(c.funkkanal) or nil,
                    status = c.status and tostring(c.status) or nil,
                }
            end
            if #out.control >= 250 then break end
        end
    end
    -- Alle Fahrzeugtypen (Export vehtypes) alle 5 Minuten mitschicken: VantPad zeigt sie in den Einheiten-Einstellungen
    if GetGameTimer() - lastTypes > 300000 or lastTypes == 0 then
        local okT, types = pcall(function() return exports[res]:vehtypes() end)
        if okT and type(types) == 'table' then
            out.types = {}
            for _, t in pairs(types) do
                if type(t) == 'table' and t.vehtype then
                    out.types[#out.types + 1] = { job = t.job and tostring(t.job) or nil, vehicleType = tostring(t.vehtype) }
                end
                if #out.types >= 500 then break end
            end
            if #out.types == 0 then out.types = nil end
        end
        lastTypes = GetGameTimer()
    end
    return out
end

--- Notruf zusätzlich in Emergency Dispatch anlegen (für Jobs mit EMD-Leitstelle). Gibt true zurück, wenn weitergeleitet.
function VP.emdEmergency(job, message, coords)
    local res = Config.EmergencyDispatch
    if not Config.EmergencyDispatchForward or not started(res) then return false end
    local allowed = Config.EmergencyDispatchJobs
    if type(allowed) == 'table' and next(allowed) ~= nil then
        local ok = false
        for _, j in ipairs(allowed) do if j == job then ok = true end end
        if not ok then return false end
    end
    -- Offizielles Ereignis laut Entwicklerdoku: TriggerEvent('emergencydispatch:emergencycall:new', job, text, coords, true)
    TriggerEvent('emergencydispatch:emergencycall:new', job, message, coords, true)
    return true
end

-- ------------------------------------------------------------------ Sperrzonen (kl_ld-sperrzonen)
-- Das Script verteilt Zonen über die Netz-Ereignisse sperrzone:create / removeNearest / removeById / removeAll.
-- VantPad hört dieselben Ereignisse mit und führt die Zonen nach derselben Logik (gleiche Nummern), damit sie
-- auf der Livemap erscheinen. Wird VantPad neu gestartet, während Zonen aktiv sind, kennt es diese nicht mehr.

local zones, zoneCounter = {}, 0

local function zonesEnabled()
    return Config.Sperrzonen and Config.Sperrzonen ~= false
end

local function sendZones(extra)
    local list = {}
    for _, z in pairs(zones) do list[#list + 1] = z end
    local body = extra or {}
    body.zones = list
    body.full = true
    VP.request('POST', '/api/fivem/zones', body, function(status, res)
        if status == 200 then
            VP.log(('Sperrzonen an VantPad gemeldet: %d aktiv'):format(#list))
        else
            VP.log(('^1Sperrzonen konnten nicht gemeldet werden (Status %s): %s^7'):format(tostring(status), res and res.error or 'keine Antwort'))
        end
    end)
end

local function jobOf(src)
    local p = VP.adapter and VP.adapter.player(src)
    return p and p.job or nil
end

-- Direkte Meldung durch das Sperrzonen-Script (zuverlässig, auch wenn ein Anticheat die Ereignisnamen tarnt):
--   exports.vantpad:sperrzonen({ { id = 1, x = .., y = .., radius = 150, reason = 'Grund', source = src }, ... })
-- Sobald das Script so meldet, wird das Mithören der Ereignisse abgeschaltet (sonst doppelt).
local direct = false
exports('sperrzonen', function(list)
    if not zonesEnabled() or type(list) ~= 'table' then return false end
    if not direct then VP.log('Sperrzonen-Script meldet direkt an VantPad.') end
    direct = true
    zones = {}
    for _, z in ipairs(list) do
        local x, y = tonumber(z.x or (z.coords and z.coords.x)), tonumber(z.y or (z.coords and z.coords.y))
        if x and y and z.id ~= nil then
            zones[tostring(z.id)] = {
                id = tostring(z.id),
                x = x + 0.0,
                y = y + 0.0,
                radius = math.max(1, math.min(5000, tonumber(z.radius) or 50)) + 0.0,
                reason = tostring(z.reason or ''):sub(1, 200),
                job = tonumber(z.source) and tonumber(z.source) > 0 and jobOf(tonumber(z.source)) or z.job,
            }
        end
    end
    sendZones()
    return true
end)

RegisterNetEvent('sperrzone:create', function(coords, radius, reason)
    if not zonesEnabled() or direct then return end
    VP.debug('Sperrzone erstellt:', json.encode(coords), tostring(radius), tostring(reason))
    local src = source
    zoneCounter = zoneCounter + 1
    if type(coords) ~= 'vector3' and type(coords) ~= 'table' then return end
    local x, y = tonumber(coords.x), tonumber(coords.y)
    if not x or not y then return end
    zones[zoneCounter] = {
        id = tostring(zoneCounter),
        x = x + 0.0,
        y = y + 0.0,
        radius = math.max(1, math.min(5000, tonumber(radius) or 50)) + 0.0,
        reason = tostring(reason or ''):sub(1, 200),
        job = src and src > 0 and jobOf(src) or nil,
    }
    sendZones()
end)

RegisterNetEvent('sperrzone:removeNearest', function()
    if not zonesEnabled() or direct then return end
    local ped = GetPlayerPed(source)
    if ped == 0 then return end
    local c = GetEntityCoords(ped)
    local nearest, best = nil, math.huge
    for id, z in pairs(zones) do
        local d = (c.x - z.x) ^ 2 + (c.y - z.y) ^ 2
        if d < best then nearest, best = id, d end
    end
    if nearest then
        zones[nearest] = nil
        sendZones()
    end
end)

RegisterNetEvent('sperrzone:removeById', function(id)
    if not zonesEnabled() or direct then return end
    id = tonumber(id)
    if id and zones[id] then
        zones[id] = nil
        sendZones()
    end
end)

RegisterNetEvent('sperrzone:removeAll', function()
    if not zonesEnabled() or direct then return end
    zones = {}
    sendZones()
end)

-- Beim Start: alte Sperrzonen-Marker auf der Livemap aufräumen (Stand des Scripts ist dann unbekannt)
CreateThread(function()
    Wait(5000)
    if zonesEnabled() then sendZones() end
end)

-- ------------------------------------------------------------------ Radar / Fahndung nach Kennzeichen
-- Spieler in Config.RadarJobs bekommen regelmäßig die Fahndungsliste (Kennzeichen → Grund). Andere Scripts
-- (z. B. der Geschwindigkeitsmesser) fragen sie im Client ab: exports.vantpad:wantedPlate('LS 4021')

local lastPlates = nil
local function radarJob(job)
    for _, j in ipairs(Config.RadarJobs or {}) do if j == job then return true end end
    return false
end

CreateThread(function()
    Wait(8000)
    while true do
        if Config.RadarJobs and #Config.RadarJobs > 0 and VP.adapter then
            local targets = {}
            for _, sid in ipairs(GetPlayers()) do
                local src = tonumber(sid)
                if radarJob(jobOf(src)) then targets[#targets + 1] = src end
            end
            if #targets > 0 then
                VP.request('GET', '/api/fivem/wanted-plates', nil, function(status, body)
                    if status ~= 200 or not body or type(body.plates) ~= 'table' then return end
                    local text = json.encode(body.plates)
                    -- Nur bei Änderung an alle, sonst nur an neu hinzugekommene Spieler (günstig)
                    for _, src in ipairs(targets) do
                        if text ~= lastPlates or not Player(src).state.vantpadPlates then
                            TriggerClientEvent('vantpad:wantedPlates', src, body.plates)
                            Player(src).state:set('vantpadPlates', true, false)
                        end
                    end
                    lastPlates = text
                end)
            end
        end
        Wait(Config.RadarRefresh or 30000)
    end
end)
