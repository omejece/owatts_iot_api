/*
 * Splitter terminals are bits of one 32-bit word: terminal N is bit N-1
 * (callers pass point = N - 1). Kept in one place so every handler sets and
 * reads them the same way.
 */

function isValidPoint(point){
    return Number.isInteger(point) && point >= 0 && point < 32;
}

// Returns the new control word (unsigned) with the point switched on or off.
// An invalid point leaves the word unchanged.
function setPoint(control, point, on){
    var word = (Number(control) || 0) >>> 0;
    if(!isValidPoint(point)){ return word; }
    var bit = (1 << point) >>> 0;
    return (on ? (word | bit) : (word & ~bit)) >>> 0;
}

function isPointSet(value, point){
    if(!isValidPoint(point)){ return false; }
    return (((Number(value) || 0) >>> point) & 1) === 1;
}

module.exports = { isValidPoint: isValidPoint, setPoint: setPoint, isPointSet: isPointSet };
