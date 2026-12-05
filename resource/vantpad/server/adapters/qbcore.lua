-- QBCore-Adapter (qb-core, auch Qbox über die qb-Bridge)
local A = { id = 'qbcore' }
local QB

function A.detect()
    return GetResourceState('qb-core') == 'started' or GetResourceState('qbx_core') == 'started'
end

function A.init()
    if GetResourceState('qb-core') == 'started' then
        QB = exports['qb-core']:GetCoreObject()
    else
        QB = exports['qbx_core']:GetCoreObject()
    end
end

function A.jobs()
    local out = {}
    for name, job in pairs(QB.Shared.Jobs or {}) do
        local grades = {}
        for level, g in pairs(job.grades or {}) do
            local n = tonumber(level) or 0
            grades[#grades + 1] = { grade = n, name = tostring(g.name or n):lower():gsub('%s+', '_'), label = tostring(g.name or n) }
        end
        table.sort(grades, function(a, b) return a.grade < b.grade end)
        out[#out + 1] = { name = name, label = job.label or name, grades = grades }
    end
    return out
end

function A.player(src)
    local p = QB.Functions.GetPlayer(src)
    if not p then return nil end
    local d = p.PlayerData
    local ci = d.charinfo or {}
    return {
        identifier = d.citizenid,
        name = ((ci.firstname or '') .. ' ' .. (ci.lastname or '')):gsub('^%s+', ''),
        job = d.job.name,
        grade = tonumber(d.job.grade and (d.job.grade.level or d.job.grade)) or 0,
        onDuty = d.job.onduty == true,
        groups = (function()
            local g = {}
            local perms = QB.Functions.GetPermission and QB.Functions.GetPermission(src)
            if type(perms) == 'table' then
                for k, v in pairs(perms) do g[#g + 1] = type(k) == 'string' and v and k or tostring(v) end
            elseif type(perms) == 'string' then
                g[1] = perms
            end
            return g
        end)(),
        hasItem = function(item)
            if GetResourceState('qb-inventory') == 'started' then
                local ok, res = pcall(function() return exports['qb-inventory']:HasItem(src, item) end)
                if ok then return res end
            end
            return p.Functions.GetItemByName(item) ~= nil
        end,
    }
end

function A.setJob(src, job, grade)
    local p = QB.Functions.GetPlayer(src)
    if p then p.Functions.SetJob(job, grade) end
end

function A.listen(emit)
    AddEventHandler('QBCore:Server:OnJobUpdate', function(src, job)
        local p = A.player(src)
        if p then emit('job', { identifier = p.identifier, job = job.name, grade = tonumber(job.grade and job.grade.level) or 0 }) end
    end)
    AddEventHandler('QBCore:Server:SetDuty', function(src, onDuty)
        local p = A.player(src)
        if p then emit('duty', { identifier = p.identifier, job = p.job, onDuty = onDuty == true }) end
    end)
    AddEventHandler('QBCore:Server:OnPlayerUnload', function(src)
        emit('dropped_src', src)
    end)
end

VP.Adapters.qbcore = A
