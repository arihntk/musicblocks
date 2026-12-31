/**
 * @license
 * MusicBlocks
 * Copyright (C) 2026 Music Blocks Contributors
 *
 * This program is free software; you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation; either version 3 of the
 * License, or (at your option) any later version.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * Integration tests for end-of-clamp dispatch inside a backward clamp
 * (`Logo.setDispatchBlock` / `tur.endOfClampSignals` in js/logo.js).
 *
 * In forward order a clamp hangs its end signal on the block below it, which runs next,
 * so the clamp ends before that block. In reverse the block above runs next, and
 * `setDispatchBlock` hangs the signal there instead. A signal fires at the end of the
 * block it hangs on, so in reverse the clamp stayed open for one more block: a hollow
 * line drew the block above it hollow, a switch ran its case after it, and a note clamp
 * kept its note state on for it.
 *
 * The real `Logo` runs here. The blocks are minimal stand-ins shaped like the real ones
 * (js/blocks/PenBlocks.js, js/blocks/FlowBlocks.js), because the concrete classes extend
 * globals that only exist in the production script-concatenation build; the same approach
 * the other dispatch integration tests in this directory use. `sameGeneration` and
 * `findBottomBlock` are copied from js/blocks.js, which cannot load under Jest.
 */

global._ = str => str;
global.Notation = jest.fn().mockImplementation(() => ({}));
global.Synth = jest.fn().mockImplementation(() => ({}));
global.Singer = {};
global.last = arr => arr[arr.length - 1];

jest.mock(
    "tone",
    () => ({
        UserMedia: jest.fn().mockImplementation(() => ({
            open: jest.fn()
        }))
    }),
    { virtual: true }
);

global.EmbeddedGraphicsScheduler =
    require("../embedded-graphics-scheduler").EmbeddedGraphicsScheduler;

const logoconstants = require("../logoconstants");
Object.assign(global, logoconstants);

const { Logo } = require("../logo");

function sameGeneration(blockList, firstBlk, childBlk) {
    if (firstBlk === null || childBlk === null) {
        return false;
    }

    if (firstBlk === childBlk) {
        return true;
    }

    let myBlock = blockList[firstBlk];
    if (myBlock.connections === null || myBlock.connections.length === 0) {
        return false;
    }

    let guard = 0;
    while (myBlock && last(myBlock.connections) !== null) {
        if (++guard > 2 * blockList.length) {
            break;
        }
        const blk = last(myBlock.connections);
        myBlock = blockList[blk];
        if (blk === childBlk) {
            return true;
        }
    }

    return false;
}

function findBottomBlock(blockList, blk) {
    if (blk === null || blk === undefined) {
        return blk;
    }

    let current = blk;
    let myBlock = blockList[current];
    if (!myBlock || myBlock.connections.length === 0) {
        return current;
    }

    let guard = 0;
    while (last(myBlock.connections) !== null) {
        if (++guard > 2 * blockList.length) {
            break;
        }
        current = last(myBlock.connections);
        myBlock = blockList[current];
    }

    return current;
}

function createTurtle() {
    return {
        singer: {
            inNoteBlock: [],
            backward: [],
            suppressOutput: true,
            justCounting: [],
            notesPlaying: []
        },
        painter: {
            hollow: false,
            depth: 0,
            doStartHollowLine() {
                this.depth += 1;
                this.hollow = true;
            },
            doEndHollowLine() {
                this.depth -= 1;
                this.hollow = this.depth > 0;
            },
            closeSVG: () => {}
        },
        queue: [],
        parentFlowQueue: [],
        listeners: {},
        endOfClampSignals: {}
    };
}

function createActivity(tur, blockList) {
    return {
        blocks: {
            blockList,
            sameGeneration: jest.fn((first, child) => sameGeneration(blockList, first, child)),
            findBottomBlock: blk => findBottomBlock(blockList, blk)
        },
        turtles: {
            turtleList: [tur],
            ithTurtle: jest.fn(() => tur),
            getTurtle: jest.fn(() => tur),
            companionTurtle: t => t,
            running: jest.fn(() => false)
        },
        stage: {
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
            dispatchEvent: jest.fn(name => {
                if (typeof name === "string" && tur.listeners[name]) {
                    tur.listeners[name]();
                }
            })
        },
        onStopTurtle: jest.fn(),
        errorMsg: jest.fn(),
        hideMsgs: jest.fn()
    };
}

function flowBlock(name, connections, flow, args, dockTypes, style) {
    return {
        name,
        connections,
        protoblock: {
            args: args || 0,
            dockTypes: dockTypes || [null],
            style: style || null,
            flow: flow || (() => null)
        },
        isValueBlock: () => false,
        isArgBlock: () => false
    };
}

// Verbatim shape of BackwardBlock.flow (js/blocks/FlowBlocks.js).
function backwardFlow(args, logo, turtle, blk) {
    const tur = logo.turtles.ithTurtle(turtle);
    const listenerName = "_backward_" + turtle + "_" + blk;
    logo.setTurtleListener(turtle, listenerName, () => tur.singer.backward.pop());
    logo.setDispatchBlock(blk, turtle, listenerName);

    let hasReachableDispatch = false;
    for (const targetBlk in tur.endOfClampSignals) {
        const signals = tur.endOfClampSignals[targetBlk];
        const idx = signals ? signals.lastIndexOf(listenerName) : -1;
        if (idx !== -1) {
            const target = logo.blockList[targetBlk];
            if (target && (target.name === "backward" || target.name === "action")) {
                signals.splice(idx, 1);
                if (signals.length === 0) {
                    delete tur.endOfClampSignals[targetBlk];
                }
            } else {
                hasReachableDispatch = true;
            }
            break;
        }
    }

    if (!hasReachableDispatch) {
        if (!tur._backwardClampBoundaries) {
            tur._backwardClampBoundaries = [];
        }
        tur._backwardClampBoundaries.push({
            boundary: tur.queue ? tur.queue.length : 0,
            listenerName,
            runDepth: logo._runDepth || 0
        });
    }

    tur.singer.backward.push(blk);
    return [logo.blocks.findBottomBlock(args[0]), 1];
}

function run(blockList) {
    const tur = createTurtle();
    const activity = createActivity(tur, blockList);
    const logo = new Logo(activity);
    activity.logo = logo;
    logo.blockList = blockList;
    logo.runFromBlockNow(logo, 0, 0, 1, null, 0);
    return tur;
}

describe("end-of-clamp dispatch inside a backward clamp", () => {
    beforeEach(() => {
        global.document.body.style.cursor = "default";
    });

    test("ends a hollow line before the block above it runs", () => {
        const seen = [];
        const blockList = [];
        const hollowFlow = (args, logo, turtle, blk) => {
            const tur = logo.turtles.ithTurtle(turtle);
            tur.painter.doStartHollowLine();
            const listenerName = "_hollowline_" + turtle;
            logo.setDispatchBlock(blk, turtle, listenerName);
            logo.setTurtleListener(turtle, listenerName, () => tur.painter.doEndHollowLine());
            return [args[0], 1];
        };
        blockList[0] = flowBlock("backward", [null, 1, null], backwardFlow, 2, [null, "in", "in"]);
        blockList[1] = flowBlock("forward", [0, 2], (a, l, t) => {
            seen.push(["above", l.turtles.ithTurtle(t).painter.hollow]);
            return null;
        });
        blockList[2] = flowBlock(
            "hollowline",
            [1, 3, 4],
            hollowFlow,
            2,
            [null, "in", "in"],
            "clamp"
        );
        blockList[3] = flowBlock("forward", [2, null], (a, l, t) => {
            seen.push(["inside", l.turtles.ithTurtle(t).painter.hollow]);
            return null;
        });
        blockList[4] = flowBlock("hidden", [2, null]);

        run(blockList);

        expect(seen).toEqual([
            ["inside", true],
            ["above", false]
        ]);
    });

    test("ends a nested hollow line and the clamp around it before the block above runs", () => {
        const seen = [];
        const blockList = [];
        const hollowFlow = (args, logo, turtle, blk) => {
            const tur = logo.turtles.ithTurtle(turtle);
            tur.painter.doStartHollowLine();
            const listenerName = "_hollowline_" + turtle + "_" + blk;
            logo.setDispatchBlock(blk, turtle, listenerName);
            logo.setTurtleListener(turtle, listenerName, () => tur.painter.doEndHollowLine());
            return [args[0], 1];
        };
        blockList[0] = flowBlock("backward", [null, 1, null], backwardFlow, 2, [null, "in", "in"]);
        blockList[1] = flowBlock("forward", [0, 2], (a, l, t) => {
            seen.push(["above", l.turtles.ithTurtle(t).painter.depth]);
            return null;
        });
        blockList[2] = flowBlock(
            "hollowline",
            [1, 3, 6],
            hollowFlow,
            2,
            [null, "in", "in"],
            "clamp"
        );
        blockList[3] = flowBlock(
            "hollowline",
            [2, 4, 5],
            hollowFlow,
            2,
            [null, "in", "in"],
            "clamp"
        );
        blockList[4] = flowBlock("forward", [3, null], (a, l, t) => {
            seen.push(["inside", l.turtles.ithTurtle(t).painter.depth]);
            return null;
        });
        blockList[5] = flowBlock("hidden", [3, null]);
        blockList[6] = flowBlock("hidden", [2, null]);

        run(blockList);

        expect(seen).toEqual([
            ["inside", 2],
            ["above", 0]
        ]);
    });

    test("runs a switch case before the block above the switch runs", () => {
        const seen = [];
        const blockList = [];
        const switchFlow = (args, logo, turtle, blk) => {
            const listenerName = "_switch_" + blk + "_" + turtle;
            logo.setDispatchBlock(blk, turtle, listenerName);
            logo.setTurtleListener(turtle, listenerName, () => seen.push(["case"]));
            return [args[1], 1];
        };
        const printFlow = label => () => {
            seen.push([label]);
            return null;
        };
        blockList[0] = flowBlock("backward", [null, 1, null], backwardFlow, 2, [null, "in", "in"]);
        blockList[1] = flowBlock("print", [0, 2], printFlow("A"));
        blockList[2] = flowBlock(
            "switch",
            [1, 8, 3, 7],
            switchFlow,
            3,
            [null, "anyin", "in", "in"],
            "clamp"
        );
        blockList[3] = flowBlock(
            "case",
            [2, 4, null, 5],
            () => null,
            3,
            [null, "numberin", "in", "in"],
            "clamp"
        );
        blockList[4] = flowBlock("print", [3, null], printFlow("B"));
        blockList[5] = flowBlock("defaultcase", [3, null, null]);
        blockList[6] = flowBlock("print", [7, null], printFlow("C"));
        blockList[7] = flowBlock("hidden", [2, 6]);
        blockList[8] = {
            name: "number",
            value: 1,
            connections: [2],
            protoblock: { args: 0, dockTypes: ["numberout"], style: "value" },
            isValueBlock: () => true,
            isArgBlock: () => false
        };

        run(blockList);

        expect(seen).toEqual([["C"], ["case"], ["A"]]);
    });

    test("ends a note clamp before the block above it runs", () => {
        const seen = [];
        const blockList = [];
        // Shaped like InvertBlock (js/blocks/PitchBlocks.js): the clamp pushes note state
        // on entry and pops it from its end-of-clamp listener.
        const noteFlow = (args, logo, turtle, blk) => {
            const tur = logo.turtles.ithTurtle(turtle);
            tur.singer.notesPlaying.push(blk);
            const listenerName = "_noteclamp_" + turtle;
            logo.setDispatchBlock(blk, turtle, listenerName);
            logo.setTurtleListener(turtle, listenerName, () => tur.singer.notesPlaying.pop());
            return [args[0], 1];
        };
        blockList[0] = flowBlock("backward", [null, 1, null], backwardFlow, 2, [null, "in", "in"]);
        blockList[1] = flowBlock("forward", [0, 2], (a, l, t) => {
            seen.push(["above", l.turtles.ithTurtle(t).singer.notesPlaying.length]);
            return null;
        });
        blockList[2] = flowBlock("noteclamp", [1, 3, 4], noteFlow, 2, [null, "in", "in"], "clamp");
        blockList[3] = flowBlock("forward", [2, null], (a, l, t) => {
            seen.push(["inside", l.turtles.ithTurtle(t).singer.notesPlaying.length]);
            return null;
        });
        blockList[4] = flowBlock("hidden", [2, null]);

        run(blockList);

        expect(seen).toEqual([
            ["inside", 1],
            ["above", 0]
        ]);
    });
});
