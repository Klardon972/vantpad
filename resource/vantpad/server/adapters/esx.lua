-- ESX-Adapter (es_extended Legacy 1.9+)
local A = { id = 'esx' }
local ESX

function A.detect()
    return GetResourceState('es_extended') == 'started'
end

function A.init()
    ESX = exports['es_extended']:getSharedObject()
end

function A.jobs()
    local out = {}
    local jobs = ESX.GetJobs and ESX.GetJobs() or {}
    for name, job in pairs(jobs) do
        local grades = {}
        for _, g in pairs(job.grades or {}) do
            grades[#grades + 1] = { grade = tonumber(g.grade) or 0, name = tostring(g.name or g.grade), label = tostring(g.label or g.name or g.grade) }
        end
        table.sort(grades, function(a, b) return a.grade < b.grade end)
        out[#out + 1] = { name = name, label = job.label or name, grades = grades }
    end
    return out
end

--- Liefert die Daten eines Spielers oder nil, wenn kein Charakter geladen ist.
function A.player(src)
    local x = ESX.GetPlayerFromId(src)
    if not x then return nil end
    local job = x.getJob and x.getJob() or x.job
    local onDuty = job.onDuty
    if onDuty == nil then onDuty = true end -- ESX ohne Dienstsystem: im Job = im Dienst
    return {
        identifier = x.identifier,
        name = x.getName and x.getName() or GetPlayerName(src),
        job = job.name,
        grade = tonumber(job.grade) or 0,
        onDuty = onDuty,
        groups = { x.getGroup and x.getGroup() or x.group },
        hasItem = function(item)
            local it = x.getInventoryItem and x.getInventoryItem(item)
            return it ~= nil and (it.count or it.amount or 0) > 0
        end,
    }
end

function A.setJob(src, job, grade)
    local x = ESX.GetPlayerFromId(src)
    if x and x.setJob then x.setJob(job, grade) end
end

function A.listen(emit)
    AddEventHandler('esx:setJob', function(src, job, lastJob)
        local p = A.player(src)
        if p then
            emit('job', { identifier = p.identifier, job = job.name, grade = tonumber(job.grade) or 0, oldJob = lastJob and lastJob.name, oldGrade = lastJob and tonumber(lastJob.grade) })
        end
    end)
    AddEventHandler('esx:playerDropped', function(src)
        emit('dropped_src', src)
    end)
end

VP.Adapters.esx = A
