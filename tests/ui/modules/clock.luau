local load = ...

local function offsetAt(utc: any, here: any): number
    local clockInfo = load({}, {
        time = function()
            return 1800000000
        end,
        date = function(format: string)
            return if format == "!*t" then utc else here
        end,
    })
    local clock = clockInfo()
    assert(clock.now == 1800000000, "now is the current time")
    return clock.offset
end

local noon = { year = 2026, yday = 180, hour = 12, min = 0 }
assert(offsetAt(noon, noon) == 0, "UTC")
assert(offsetAt(noon, { year = 2026, yday = 180, hour = 14, min = 0 }) == 7200, "two hours east")
assert(offsetAt(noon, { year = 2026, yday = 180, hour = 8, min = 30 }) == -12600, "three and a half hours west")
assert(offsetAt({ year = 2026, yday = 180, hour = 23, min = 0 }, { year = 2026, yday = 181, hour = 4, min = 30 }) == 19800, "east, already the next day")
assert(offsetAt({ year = 2027, yday = 1, hour = 2, min = 0 }, { year = 2026, yday = 365, hour = 21, min = 0 }) == -18000, "west, still the old year")
assert(offsetAt({ year = 2026, yday = 365, hour = 20, min = 0 }, { year = 2027, yday = 1, hour = 5, min = 0 }) == 32400, "east, already the new year")
