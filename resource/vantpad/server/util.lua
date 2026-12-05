VP = VP or {}
VP.Adapters = {}

VP.url = GetConvar('vantpad_url', ''):gsub('/+$', '')
VP.token = GetConvar('vantpad_token', '')
VP.version = GetResourceMetadata(GetCurrentResourceName(), 'version', 0) or '0.0.0'

function VP.log(...)
    print('^5[VantPad]^7 ' .. table.concat({ ... }, ' '))
end

function VP.debug(...)
    if Config.Debug then VP.log(...) end
end

--- 'remote' = VantPad-Server, 'fallback' = Notbetrieb im FiveM-Server (server/fallback.js)
VP.mode = 'remote'

--- HTTP-Anfrage direkt an den VantPad-Server (auch im Notbetrieb, um die Rueckkehr zu erkennen).
function VP.remoteRequest(method, path, data, cb)
    if VP.url == '' or VP.token == '' then
        if cb then cb(0, nil) end
        return
    end
    local body = data and json.encode(data) or ''
    PerformHttpRequest(VP.url .. path, function(status, text)
        local decoded = nil
        if text and text ~= '' then
            local ok, res = pcall(json.decode, text)
            if ok then decoded = res end
        end
        if status >= 400 or status == 0 then
            VP.debug(method, path, 'fehlgeschlagen:', status, text or '')
        end
        if cb then cb(status, decoded) end
    end, method, body, {
        ['Content-Type'] = 'application/json',
        ['X-VantPad-Token'] = VP.token,
    })
end

-- Anfragen an den Notbetrieb laufen ueber Ereignisse an fallback.js (gleiche Resource, kein Port)
local pending, nextId = {}, 0
AddEventHandler('vantpad:fb:res', function(id, status, text)
    local cb = pending[id]
    if not cb then return end
    pending[id] = nil
    local decoded = nil
    if text and text ~= '' then
        local ok, res = pcall(json.decode, text)
        if ok then decoded = res end
    end
    cb(status, decoded)
end)

local function localRequest(method, path, data, cb)
    nextId = nextId + 1
    if cb then pending[nextId] = cb end
    TriggerEvent('vantpad:fb:req', nextId, method, path, data and json.encode(data) or nil)
end

--- Anfrage an VantPad: je nach Betriebsart an den VantPad-Server oder an den Notbetrieb. Ruft cb(status, body) auf.
function VP.request(method, path, data, cb)
    if VP.mode == 'fallback' then return localRequest(method, path, data, cb) end
    return VP.remoteRequest(method, path, data, cb)
end

--- Synchrone Variante für Exports/Befehle (nur in Threads verwenden)
function VP.await(method, path, data)
    local p = promise.new()
    VP.request(method, path, data, function(status, body) p:resolve({ status = status, body = body }) end)
    return Citizen.Await(p)
end

--- "license:abc" des Spielers
--- Gruppen des Spielers fuer den Superuser-Modus: Framework-Gruppe (ESX group / QBCore-Rechte) und
--- ACE-Gruppen aus Config.SuperuserAce (z. B. group.pl). Wer die ACE "vantpad.superuser" hat, darf immer.
function VP.groups(src, p)
    local out, seen = {}, {}
    local function add(g)
        if type(g) ~= 'string' or g == '' or seen[g] then return end
        seen[g] = true
        out[#out + 1] = g
    end
    if p and p.groups then for _, g in ipairs(p.groups) do add(g) end end
    for _, g in ipairs(Config.SuperuserAce or {}) do
        if IsPlayerAceAllowed(src, 'group.' .. g) then add(g) end
    end
    if IsPlayerAceAllowed(src, 'vantpad.superuser') then add('ace:vantpad.superuser') end
    return out
end

function VP.license(src)
    for _, id in ipairs(GetPlayerIdentifiers(src)) do
        if id:sub(1, 8) == 'license:' then return id end
    end
    return nil
end
