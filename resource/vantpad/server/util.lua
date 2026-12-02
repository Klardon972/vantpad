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

--- HTTP-Anfrage an den VantPad-Server. Ruft cb(status, body) auf.
function VP.request(method, path, data, cb)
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

--- Synchrone Variante für Exports/Befehle (nur in Threads verwenden)
function VP.await(method, path, data)
    local p = promise.new()
    VP.request(method, path, data, function(status, body) p:resolve({ status = status, body = body }) end)
    return Citizen.Await(p)
end

--- "license:abc" des Spielers
function VP.license(src)
    for _, id in ipairs(GetPlayerIdentifiers(src)) do
        if id:sub(1, 8) == 'license:' then return id end
    end
    return nil
end
