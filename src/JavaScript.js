import { parseScript } from 'meriyah';

const WALK_STOP = Symbol('WALK_STOP');
const indent = '  ';

const jsBuiltIns = new Set([
    'AbortController', 'AbortSignal', 'Array', 'ArrayBuffer', 'AsyncContext',
    'Atomics', 'AudioContext', 'BigInt', 'BigInt64Array', 'BigUint64Array',
    'Blob', 'Boolean', 'BroadcastChannel', 'Buffer', 'CanvasRenderingContext2D',
    'clearImmediate', 'clearInterval', 'clearTimeout', 'confirm', 'console', 'Crypto',
    'CustomEvent', 'DataView', 'Date', 'decodeURI', 'decodeURIComponent',
    'document', 'Element', 'encodeURI', 'encodeURIComponent', 'Error', 'escape',
    'eval', 'Event', 'EventTarget', 'fetch', 'File', 'FileReader', 'Float32Array',
    'Float64Array', 'FormData', 'function', 'global', 'globalThis', 'hasOwnProperty',
    'Headers', 'History', 'HTMLElement', 'HTMLCollection', 'IDBKeyRange',
    'Infinity', 'Int16Array', 'Int32Array', 'Int8Array', 'Intl', 'IntersectionObserver',
    'isFinite', 'isNaN', 'isPrototypeOf', 'JSON', 'location', 'log', 'Map', 'Math',
    'MediaRecorder', 'MediaSource', 'MediaStream', 'MemberExpression',
    'MutationObserver', 'NaN', 'navigator', 'Node', 'NodeList', 'Number', 'Object',
    'OfflineAudioContext', 'parse', 'parseFloat', 'parseInt', 'Performance', 'process',
    'Promise', 'prompt', 'prototype', 'Proxy', 'ReadableStream', 'Reflect',
    'RegExp', 'requestAnimationFrame', 'requestIdleCallback', 'Request', 'Response',
    'ResizeObserver', 'Screen', 'setImmediate', 'setInterval', 'setTimeout',
    'SharedArrayBuffer', 'SharedWorker', 'SourceBuffer', 'split', 'String', 'stringify',
    'structuredClone', 'SubtleCrypto', 'Symbol', 'TextDecoder', 'TextEncoder',
    'this', 'toString', 'TransformStream', 'Uint16Array', 'Uint32Array', 'Uint8Array',
    'Uint8ClampedArray', 'undefined', 'unescape', 'URL', 'URLSearchParams',
    'valueOf', 'WeakMap', 'WeakSet', 'WebAssembly', 'WebGLRenderingContext',
    'window', 'Worker', 'WritableStream', 'XMLHttpRequest', 'alert', 'arguments',
    'atob', 'btoa', 'cancelAnimationFrame', 'cancelIdleCallback', 'queueMicrotask'
]);

const hasOwn = Object.prototype.hasOwnProperty;

function walkAst(root, visitor) {
    if (!root || typeof root !== 'object') return;

    const stack = [{
        node:root,
        parent:null,
        exit:false
    }];

    const ancestors = [];

    const enter = typeof visitor === 'function'
        ? visitor
        : visitor.enter ?? null;

    const leave = typeof visitor === 'function'
        ? null
        : visitor.leave ?? null;

    while (stack.length > 0) {
        const frame = stack.pop();
        const { node, parent, exit } = frame;

        if (exit) {
            ancestors.pop();

            if (leave && leave(node, parent, ancestors) === WALK_STOP) {
                break;
            }

            continue;
        }

        if (!node || typeof node.type !== 'string') {
            continue;
        }

        const result = enter
            ? enter(node, parent, ancestors)
            : undefined;

        if (result === WALK_STOP) {
            break;
        }

        if (result === true) {
            continue;
        }

        stack.push({
            node,
            parent,
            exit: true
        });

        ancestors.push(node);

        for (const key in node) {
            if (
                key === 'loc' ||
                key === 'range' ||
                key === 'start' ||
                key === 'end'
            ) {
                continue;
            }

            if (!hasOwn.call(node, key)) {
                continue;
            }

            const value = node[key];

            if (!value) {
                continue;
            }

            if (Array.isArray(value)) {
                for (let i = value.length - 1; i >= 0; i--) {
                    const item = value[i];

                    if (item && typeof item.type === 'string') {
                        stack.push({
                            node: item,
                            parent: node,
                            exit: false
                        });
                    }
                }

                continue;
            }

            if (typeof value === 'object' && typeof value.type === 'string') {
                stack.push({
                    node: value,
                    parent: node,
                    exit: false
                });
            }
        }
    }
}

function getNodeSourceRange(node) {
    if (!node) return null;
    if (Array.isArray(node.range)) return node.range;

    if (typeof node.start === 'number' && typeof node.end === 'number') {
        return [node.start, node.end];
    }

    return null;
}

function extractNodeSource(node, source) {
    const range = getNodeSourceRange(node);

    return range
        ? source.slice(range[0], range[1])
        : null;
}

function memberToString(memberExpression, source) {
    if (memberExpression.type !== 'MemberExpression') {
        return null;
    }

    const segments = [];
    let current = memberExpression;

    while (current && current.type === 'MemberExpression') {
        const property = current.property;

        if (!property) {
            return null;
        }

        if (current.computed) {
            const propertySource = extractNodeSource(property, source);

            if (!propertySource) {
                return null;
            }

            segments.unshift(`[${propertySource.trim()}]`);
        } else {
            if (property.type !== 'Identifier') {
                return null;
            }

            segments.unshift(`.${property.name}`);
        }

        current = current.object;
    }

    let base = null;

    if (current?.type === 'Identifier') {
        base = current.name;
    } else if (current?.type === 'ThisExpression') {
        base = 'this';
    }

    return base
        ? base + segments.join('')
        : null;
}

function memberBaseName(memberExpression, source) {
    let target = memberExpression.object;

    while (target && target.type === 'MemberExpression') {
        const parentName = memberToString(target, source);

        if (parentName) {
            return parentName;
        }

        target = target.object;
    }

    if (target?.type === 'Identifier') {
        return target.name;
    }

    if (target?.type === 'ThisExpression') {
        return 'this';
    }

    return null;
}

function generateWrapper(functionName, targetFunction, args, useNew = false) {
    const parameters = args.join(', ');
    return [
        `${indent}function ${functionName}(${parameters}) {`,
        `${indent}${indent}return ${useNew ? 'new ' : ''}${targetFunction}(${parameters});`,
        `${indent}}`
    ].join('\n');
}

function parseFunctionArguments(analyzer, args) {
    const params = [];
    const source = analyzer.getSource();
    const declaredVariables = analyzer.declaredVariables;

    for (const arg of args) {
        if (
            arg.type === 'Identifier' &&
            declaredVariables.has(arg.name)
        ) {
            params.push(arg.name);
        } else if (
            arg.type === 'Literal' &&
            (
                typeof arg.value === 'string' ||
                typeof arg.value === 'number'
            )
        ) {
            params.push(JSON.stringify(arg.value));
        } else if (arg.type === 'UnaryExpression') {
            const argSource = extractNodeSource(arg, source);

            if (argSource) {
                params.push(argSource.trim());
            }
        } else if (
            arg.type === 'AssignmentPattern' &&
            arg.left.type === 'Identifier'
        ) {
            params.push(arg.left.name);
        } else if (arg.type === 'Identifier') {
            params.push(arg.name);
        } else if (!params.includes('input')) {
            params.push('input');
        }
    }

    return params;
}

function createWrapperFunction(analyzer, name, node) {
    if (
        node.type === 'CallExpression' &&
        node.callee.type === 'Identifier' &&
        analyzer.declaredVariables.has(node.callee.name)
    ) {
        return generateWrapper(
            name,
            node.callee.name,
            parseFunctionArguments(analyzer, node.arguments)
        );
    }

    if (
        node.type === 'VariableDeclarator' &&
        node.init?.type === 'FunctionExpression' &&
        node.id.type === 'Identifier'
    ) {
        return generateWrapper(
            name,
            node.id.name,
            parseFunctionArguments(analyzer, node.init.params)
        );
    }

    if (
        node.type === 'NewExpression' &&
        node.callee.type === 'MemberExpression' &&
        node.callee.object.type === 'Identifier'
    ) {
        const targetFunction = memberToString(
            node.callee,
            analyzer.getSource()
        );

        if (!targetFunction) {
            return undefined;
        }

        return generateWrapper(
            name,
            targetFunction,
            parseFunctionArguments(analyzer, node.arguments),
            true
        );
    }
}

function nsigMatcher(node) {
    if (node.type !== 'VariableDeclarator') {
        return false;
    }

    const init = node.init;

    if (!init || init.type !== 'FunctionExpression') {
        return false;
    }

    if (init.params.length < 3) {
        return false;
    }

    const [url, sigName, sigValue] = init.params;

    if (
        url.type !== 'Identifier' ||
        sigName.type !== 'AssignmentPattern' ||
        sigValue.type !== 'AssignmentPattern'
    ) {
        return false;
    }

    const body = init.body;
    const blockStatementBody = body?.body || [];

    let hasUrlCtor = false;
    let hasSetAlr = false;

    for (const statement of blockStatementBody) {
        if (statement.type !== 'ExpressionStatement') {
            continue;
        }

        const expr = statement.expression;

        if (
            expr.type === 'AssignmentExpression' &&
            expr.operator === '=' &&
            expr.left.type === 'Identifier' &&
            expr.left.name === url.name
        ) {
            const right = expr.right;
            if (
                right.type === 'NewExpression' &&
                right.callee.type === 'MemberExpression'
            ) {
                hasUrlCtor = true;
            }
        }

        if (
            expr.type === 'CallExpression' &&
            expr.callee.type === 'MemberExpression'
        ) {
            const args = expr.arguments;
            if (
                args.length === 2 &&
                args[0].type === 'Literal' &&
                args[0].value === 'alr' &&
                args[1].type === 'Literal' &&
                args[1].value === 'yes'
            ) {
                hasSetAlr = true;
            }
        }
    }

    if (!hasUrlCtor || !hasSetAlr) {
        return false;
    }

    return node;
}

function timestampMatcher(node) {
    if (
        node.type !== 'VariableDeclarator' ||
        node.init?.type !== 'FunctionExpression'
    ) {
        return false;
    }

    const funcBody = node.init.body;

    if (!funcBody) {
        return false;
    }

    let foundObject = null;

    walkAst(
        funcBody, (innerNode) => {
            if (innerNode.type === 'ObjectExpression') {
                for (const prop of innerNode.properties) {
                    if (
                        prop.type === 'Property' &&
                        prop.key.type === 'Identifier' &&
                        prop.key.name === 'signatureTimestamp'
                    ) {
                        foundObject = prop;
                        return WALK_STOP;
                    }
                }
            }
        }
    );

    return foundObject || false;
}

class JsAnalyzer {
    source;
    programAst;
    hasExtractions;
    extractionStates;

    dependentsTracker = new Map();
    pendingPrototypeAliasBinding = null;
    iifeParamName = null;
    declaredVariables = new Map();

    constructor(code, options = {}) {
        this.source = code;

        const extractionConfigs = options.extractions
            ? Array.isArray(options.extractions)
                ? options.extractions
                : [options.extractions]
            : [];

        this.extractionStates = extractionConfigs.map((config) => ({
            config: {
                collectDependencies: true,
                stopWhenReady: true,
                ...config
            },
            dependencies: new Set(),
            dependents: new Set(),
            ready: false
        }));

        this.hasExtractions = this.extractionStates.length > 0;

        this.programAst = parseScript(code, {
            ranges: true,
            loc: false,
            module: false
        });

        this.analyzeAst();
    }

    analyzeAst() {
        let iifeBody;

        for (const statement of this.programAst.body) {
            if (
                statement.type !== 'ExpressionStatement' ||
                statement.expression.type !== 'CallExpression'
            ) {
                continue;
            }

            const callExpr = statement.expression;

            if (callExpr.callee.type !== 'FunctionExpression') {
                continue;
            }

            const funcExpr = callExpr.callee;
            const firstParam = funcExpr.params.length > 0
                ? funcExpr.params[0]
                : null;

            if (!this.iifeParamName && firstParam?.type === 'Identifier') {
                this.iifeParamName = firstParam.name;
            }

            if (funcExpr.body?.type === 'BlockStatement') {
                iifeBody = funcExpr.body;
                break;
            }
        }

        if (!iifeBody) {
            return;
        }

        for (const currentNode of iifeBody.body) {
            switch (currentNode.type) {
                case 'ExpressionStatement': {
                    const assignment = currentNode.expression;

                    if (assignment.type !== 'AssignmentExpression') {
                        continue;
                    }

                    const left = assignment.left;
                    const right = assignment.right;

                    if (
                        right.type === 'MemberExpression' &&
                        !right.computed &&
                        right.property.type === 'Identifier' &&
                        right.property.name === 'prototype'
                    ) {
                        const prototypeSourceExpr = memberToString(
                            right,
                            this.source
                        );

                        const aliasTargetExpr = left.type === 'Identifier'
                            ? left.name
                            : memberToString(left, this.source);

                        if (prototypeSourceExpr) {
                            const prototypeOwnerMeta = this.declaredVariables.get(
                                prototypeSourceExpr.replace('.prototype', '')
                            );

                            if (aliasTargetExpr && prototypeOwnerMeta) {
                                const aliasedPrototypeMembers = new Set();
                                const aliasExpr = `${aliasTargetExpr}.`;

                                this.pendingPrototypeAliasBinding = [
                                    aliasExpr,
                                    prototypeOwnerMeta
                                ];

                                prototypeOwnerMeta.prototypeAliases.set(
                                    aliasExpr,
                                    aliasedPrototypeMembers
                                );
                            }
                        }
                    }

                    if (left.type === 'Identifier') {
                        const existingVariable = this.declaredVariables.get(left.name);

                        if (!existingVariable) {
                            continue;
                        }

                        existingVariable.node.init = right;

                        if (this.needsDependencyAnalysis(right)) {
                            existingVariable.dependencies = this.findDependencies(
                                assignment.right,
                                left.name
                            );
                        }

                        if (this.onMatch(existingVariable.node, existingVariable)) {
                            return;
                        }
                    } else if (left.type === 'MemberExpression') {
                        const memberName = memberToString(left, this.source);
                        const activeAliasExpr = this.pendingPrototypeAliasBinding?.[0];

                        if (
                            activeAliasExpr &&
                            (
                                memberName?.includes(activeAliasExpr) ||
                                memberName === activeAliasExpr.slice(0, -1)
                            )
                        ) {
                            const aliasOwnerMeta = this.declaredVariables.get(
                                this.pendingPrototypeAliasBinding?.[1].name || ''
                            );

                            if (aliasOwnerMeta) {
                                const existingAliasedMembers = aliasOwnerMeta.prototypeAliases.get(
                                    activeAliasExpr
                                );

                                const aliasedMemberMeta = {
                                    name: memberName,
                                    node: currentNode,
                                    dependents: this.dependentsTracker.get(memberName) || new Set(),
                                    predeclared: false,
                                    prototypeAliases: new Map(),
                                    dependencies: this.findDependencies(right, memberName)
                                };

                                if (existingAliasedMembers) {
                                    existingAliasedMembers.add(aliasedMemberMeta);
                                } else {
                                    aliasOwnerMeta.prototypeAliases.set(
                                        activeAliasExpr,
                                        new Set([aliasedMemberMeta])
                                    );
                                }
                            }
                        } else {
                            this.pendingPrototypeAliasBinding = null;
                        }

                        if (!memberName || this.declaredVariables.has(memberName)) {
                            continue;
                        }

                        const metadata = {
                            name: memberName,
                            node: currentNode,
                            dependents: this.dependentsTracker.get(memberName) || new Set(),
                            predeclared: false,
                            prototypeAliases: new Map(),
                            dependencies: this.findDependencies(right, memberName)
                        };

                        const baseName = memberBaseName(left, this.source);

                        if (
                            baseName &&
                            baseName !== memberName &&
                            !baseName.startsWith('this.')
                        ) {
                            metadata.dependencies.add(
                                baseName.replace('.prototype', '')
                            );
                        }

                        if (this.dependentsTracker.has(memberName)) {
                            this.dependentsTracker.delete(memberName);
                        }

                        this.declaredVariables.set(memberName, metadata);

                        if (this.onMatch(currentNode, metadata)) {
                            return;
                        }
                    }

                    break;
                }

                case 'VariableDeclaration': {
                    this.pendingPrototypeAliasBinding = null;

                    for (const declaration of currentNode.declarations) {
                        if (declaration.id.type !== 'Identifier') {
                            continue;
                        }

                        const metadata = {
                            name: declaration.id.name,
                            node: declaration,
                            dependents: this.dependentsTracker.get(declaration.id.name) || new Set(),
                            prototypeAliases: new Map(),
                            dependencies: new Set(),
                            predeclared: false
                        };

                        const init = declaration.init;

                        if (!init && currentNode.kind === 'var') {
                            metadata.predeclared = true;
                        } else if (init && this.needsDependencyAnalysis(init)) {
                            metadata.dependencies = this.findDependencies(
                                init,
                                metadata.name
                            );
                        }

                        if (this.dependentsTracker.has(metadata.name)) {
                            this.dependentsTracker.delete(metadata.name);
                        }

                        this.declaredVariables.set(metadata.name, metadata);

                        if (this.onMatch(declaration, metadata)) {
                            return;
                        }
                    }

                    break;
                }
            }
        }
    }

    /**
     * Quick check if node type requires dependency analysis.
     */
    needsDependencyAnalysis(node) {
        if (!node) {
            return false;
        }

        switch (node.type) {
            case 'FunctionExpression':
            case 'ArrowFunctionExpression':
            case 'ArrayExpression':
            case 'LogicalExpression':
            case 'CallExpression':
            case 'NewExpression':
            case 'MemberExpression':
            case 'BinaryExpression':
            case 'ConditionalExpression':
            case 'ObjectExpression':
            case 'SequenceExpression':
            case 'ClassExpression':
            case 'Identifier':
                return true;

            default:
                return false;
        }
    }

    onMatch(node, metadata) {
        if (!this.hasExtractions) {
            return false;
        }

        let matched = false;
        let result = false;

        for (const state of this.extractionStates) {
            if (!state.node) {
                if (node.type === 'VariableDeclarator' && !node.init) {
                    continue;
                }

                result = state.config.match(node);

                if (!result) {
                    continue;
                }

                state.node = node;
                matched = true;

                if (metadata) {
                    state.metadata = metadata;
                    state.dependents = metadata.dependents;
                    state.dependencies = metadata.dependencies;

                    if (typeof result !== 'boolean') {
                        state.matchContext = result;
                    }
                }

                this.refreshExtractionState(state);
            } else if (state.node !== node) {
                this.refreshExtractionState(state);

                if (this.shouldStopTraversal()) {
                    return true;
                }
            }
        }

        if (!matched) {
            return false;
        }

        return this.shouldStopTraversal();
    }

    refreshExtractionState(state) {
        if (!state.node) {
            state.ready = false;
            return;
        }

        if (state.config.collectDependencies === false) {
            state.ready = true;
            return;
        }

        if (!state.metadata) {
            state.ready = false;
            return;
        }

        state.ready = this.areDependenciesResolved(state.dependencies);
    }

    shouldStopTraversal() {
        if (!this.hasExtractions) {
            return false;
        }

        let hasStoppingTarget = false;

        for (const state of this.extractionStates) {
            if (state.config.stopWhenReady === false) {
                continue;
            }

            hasStoppingTarget = true;

            if (!state.node || !state.ready) {
                return false;
            }
        }

        return hasStoppingTarget;
    }

    areDependenciesResolved(dependencies, seen = new Set()) {
        if (!dependencies || dependencies.size === 0) {
            return true;
        }

        for (const dependency of dependencies) {
            if (!dependency) {
                continue;
            }

            if (
                jsBuiltIns.has(dependency) ||
                dependency === this.iifeParamName ||
                seen.has(dependency)
            ) {
                continue;
            }

            const depMeta = this.declaredVariables.get(dependency);

            if (!depMeta) {
                return false;
            }

            seen.add(dependency);

            if (!this.areDependenciesResolved(depMeta.dependencies, seen)) {
                return false;
            }
        }

        return true;
    }

    findDependencies(rootNode, identifierName) {
        const dependencies = new Set();

        if (!rootNode) {
            return dependencies;
        }

        const scopeStack = [{
            names: new Set(),
            type: 'block'
        }];

        const currentScope = () => scopeStack[scopeStack.length - 1];

        const isInScope = (name) => {
            for (let i = scopeStack.length - 1; i >= 0; i--) {
                if (scopeStack[i].names.has(name)) {
                    return true;
                }
            }

            return false;
        };

        const rootIdentifierName =
            'id' in rootNode && rootNode?.id?.type === 'Identifier'
                ? rootNode.id.name
                : undefined;

        const collectBindingIdentifiers = (pattern, target) => {
            if (!pattern) {
                return;
            }

            switch (pattern.type) {
                case 'Identifier':
                    target.add(pattern.name);
                    break;

                case 'ObjectPattern':
                    for (const prop of pattern.properties) {
                        if (prop.type === 'RestElement') {
                            collectBindingIdentifiers(prop.argument, target);
                        } else if (prop.type === 'Property') {
                            collectBindingIdentifiers(prop.value, target);
                        }
                    }
                    break;

                case 'ArrayPattern':
                    for (const element of pattern.elements) {
                        if (element) {
                            collectBindingIdentifiers(element, target);
                        }
                    }
                    break;

                case 'RestElement':
                    collectBindingIdentifiers(pattern.argument, target);
                    break;

                case 'AssignmentPattern':
                    collectBindingIdentifiers(pattern.left, target);
                    break;
            }
        };

        const collectParams = (fnNode, target) => {
            if (!fnNode?.params) {
                return;
            }

            for (const param of fnNode.params) {
                collectBindingIdentifiers(param, target);
            }
        };

        walkAst(rootNode, {
            enter: (node, parent) => {
                switch (node.type) {
                    case 'FunctionDeclaration':
                    case 'FunctionExpression':
                    case 'ArrowFunctionExpression': {
                        const isDeclaration = node.type === 'FunctionDeclaration';
                        const functionName = 'id' in node
                            ? node.id?.name
                            : undefined;

                        if (isDeclaration && functionName) {
                            currentScope().names.add(functionName);
                        }

                        const functionScope = {
                            names: new Set(),
                            type: 'function'
                        };

                        if (
                            node.type === 'FunctionExpression' &&
                            functionName
                        ) {
                            functionScope.names.add(functionName);
                        }

                        collectParams(node, functionScope.names);
                        scopeStack.push(functionScope);
                        break;
                    }

                    case 'BlockStatement':
                        scopeStack.push({
                            names: new Set(),
                            type: 'block'
                        });
                        break;

                    case 'CatchClause': {
                        const names = new Set();

                        if (node.param) {
                            collectBindingIdentifiers(node.param, names);
                        }

                        scopeStack.push({
                            names,
                            type: 'block'
                        });
                        break;
                    }

                    case 'VariableDeclaration': {
                        const targetScope = node.kind === 'var'
                            ? scopeStack.findLast((scope) => scope.type === 'function') ?? currentScope()
                            : currentScope();

                        for (const declaration of node.declarations) {
                            collectBindingIdentifiers(
                                declaration.id,
                                targetScope.names
                            );
                        }

                        break;
                    }

                    case 'ClassDeclaration':
                        if (node.id?.name) {
                            currentScope().names.add(node.id.name);
                        }
                        break;

                    case 'LabeledStatement':
                        if (node.label?.type === 'Identifier') {
                            currentScope().names.add(node.label.name);
                        }
                        break;

                    case 'Identifier': {
                        if (node.name === rootIdentifierName) {
                            return;
                        }

                        if (
                            parent?.type === 'Property' &&
                            parent.key === node &&
                            !parent.computed
                        ) {
                            return;
                        }

                        if (
                            parent?.type === 'MethodDefinition' &&
                            parent.key === node &&
                            !parent.computed
                        ) {
                            return;
                        }

                        if (
                            parent?.type === 'MemberExpression' &&
                            parent.property === node &&
                            !parent.computed
                        ) {
                            if (parent.object.type === 'ThisExpression') {
                                return;
                            }

                            const full = memberToString(parent, this.source);

                            if (!full) {
                                return;
                            }

                            const declaredVariable = this.declaredVariables.get(full);

                            if (declaredVariable) {
                                declaredVariable.dependents.add(identifierName);
                                dependencies.add(full);
                            } else if (parent.object.type === 'Identifier') {
                                const baseName = parent.object.name;
                                const declaredBaseVariable = this.declaredVariables.get(baseName);

                                if (
                                    (declaredBaseVariable || baseName === this.iifeParamName) &&
                                    !isInScope(baseName) &&
                                    !jsBuiltIns.has(baseName)
                                ) {
                                    declaredBaseVariable?.dependents.add(identifierName);
                                    dependencies.add(full);

                                    const existingTracker = this.dependentsTracker.get(full);

                                    if (existingTracker) {
                                        existingTracker.add(identifierName);
                                    } else {
                                        this.dependentsTracker.set(
                                            full,
                                            new Set([identifierName])
                                        );
                                    }
                                }
                            }

                            return;
                        }

                        if (parent?.type === 'MetaProperty') {
                            return;
                        }

                        if (
                            isInScope(node.name) ||
                            jsBuiltIns.has(node.name)
                        ) {
                            return;
                        }

                        dependencies.add(node.name);

                        const declaredVariable = this.declaredVariables.get(node.name);

                        if (declaredVariable) {
                            declaredVariable.dependents.add(identifierName);
                        } else {
                            const existing = this.dependentsTracker.get(node.name);

                            if (existing) {
                                existing.add(identifierName);
                            } else {
                                this.dependentsTracker.set(
                                    node.name,
                                    new Set([identifierName])
                                );
                            }
                        }

                        break;
                    }

                    case 'ForStatement':
                    case 'ForInStatement':
                    case 'ForOfStatement':
                        scopeStack.push({
                            names: new Set(),
                            type: 'block'
                        });
                        break;
                }
            },

            leave: (node) => {
                switch (node.type) {
                    case 'FunctionDeclaration':
                    case 'FunctionExpression':
                    case 'ArrowFunctionExpression':
                    case 'BlockStatement':
                    case 'CatchClause':
                    case 'ForStatement':
                    case 'ForInStatement':
                    case 'ForOfStatement':
                        if (scopeStack.length > 1) {
                            scopeStack.pop();
                        }
                        break;
                }
            }
        });

        return dependencies;
    }

    getExtractedMatches() {
        return this.extractionStates.filter((state) => !!state.node);
    }

    getSource() {
        return this.source;
    }
}

class JsExtractor {
    analyzer;

    constructor(analyzer) {
        this.analyzer = analyzer;
    }

    areSafeArgs(args, mode = 'strict') {
        return (args ?? []).every((arg) => {
            if (!arg || arg.type === 'SpreadElement') {
                return false;
            }

            return this.isSafeInitializer(arg, mode);
        });
    }

    isSafeInitializer(node, mode = 'strict') {
        if (!node) {
            return true;
        }

        switch (node.type) {
            case 'ClassExpression':
                return true;

            case 'Literal':
                return (
                    typeof node.value === 'string' ||
                    typeof node.value === 'number' ||
                    typeof node.value === 'boolean' ||
                    node.value === null ||
                    Boolean(node.regex)
                );

            case 'TemplateLiteral':
                return node.expressions.every((expr) =>
                    this.isSafeInitializer(expr, mode)
                );

            case 'ArrayExpression':
                return node.elements.every((element) => {
                    if (!element) {
                        return true;
                    }

                    if (element.type === 'SpreadElement') {
                        return false;
                    }

                    return this.isSafeInitializer(element, mode);
                });

            case 'ObjectExpression':
                return node.properties.every((property) => {
                    if (
                        property.type !== 'Property' ||
                        property.computed ||
                        property.kind !== 'init'
                    ) {
                        return false;
                    }

                    const value = property.value;

                    if (!value) {
                        return false;
                    }

                    return (
                        value.type === 'FunctionExpression' ||
                        value.type === 'ArrowFunctionExpression' ||
                        value.type === 'Literal'
                    );
                });

            case 'CallExpression':
                if (
                    node.callee.type === 'Identifier' &&
                    jsBuiltIns.has(node.callee.name)
                ) {
                    return this.areSafeArgs(node.arguments, mode);
                }

                if (node.callee.type === 'MemberExpression') {
                    if (!this.isSafeInitializer(node.callee.object, mode)) {
                        return false;
                    }

                    if (mode === 'strict') {
                        const propertyName = node.callee.property.type === 'Identifier'
                            ? node.callee.property.name
                            : '';

                        if (
                            node.callee.computed ||
                            !jsBuiltIns.has(propertyName)
                        ) {
                            return false;
                        }
                    }

                    return this.areSafeArgs(node.arguments, mode);
                }

                return false;

            case 'NewExpression':
                if (node.callee.type === 'Identifier') {
                    if (jsBuiltIns.has(node.callee.name)) {
                        return this.areSafeArgs(node.arguments, mode);
                    }

                    if (mode === 'loose') {
                        return this.areSafeArgs(node.arguments, mode);
                    }
                }

                return false;

            case 'UnaryExpression':
                return this.isSafeInitializer(node.argument, mode);

            case 'FunctionExpression':
            case 'ArrowFunctionExpression':
            case 'Identifier':
                return true;

            case 'MemberExpression':
                if (mode === 'loose') {
                    if (
                        node.computed &&
                        !this.isSafeInitializer(node.property, mode)
                    ) {
                        return false;
                    }

                    return this.isSafeInitializer(node.object, mode);
                }

                return (
                    !node.computed &&
                    node.property.type === 'Identifier' &&
                    node.property.name === 'prototype'
                );

            case 'LogicalExpression':
            case 'BinaryExpression':
                return (
                    this.isSafeInitializer(node.left, mode) &&
                    this.isSafeInitializer(node.right, mode)
                );

            case 'ConditionalExpression':
                if (mode === 'loose') {
                    return (
                        this.isSafeInitializer(node.test, mode) &&
                        this.isSafeInitializer(node.consequent, mode) &&
                        this.isSafeInitializer(node.alternate, mode)
                    );
                }

                return false;

            case 'SequenceExpression':
                if (mode === 'loose') {
                    return node.expressions.every((expr) =>
                        this.isSafeInitializer(expr, mode)
                    );
                }

                return false;

            case 'AssignmentExpression':
                if (
                    node.left.type === 'MemberExpression' &&
                    !node.left.computed
                ) {
                    const object = node.left.object;

                    if (
                        object.type === 'Identifier' &&
                        this.analyzer.declaredVariables.get(object.name)?.node.init !== undefined
                    ) {
                        return this.isSafeInitializer(node.right, mode);
                    }
                } else if (node.left.type === 'Identifier') {
                    if (this.analyzer.declaredVariables.has(node.left.name)) {
                        return this.isSafeInitializer(node.right, mode);
                    }
                }

                return false;

            default:
                return false;
        }
    }

    getInitializerFallback(init) {
        switch (init?.type) {
            case 'ObjectExpression':
            case 'NewExpression':
            case 'MemberExpression':
            case 'LogicalExpression':
                return '{}';

            case 'ArrayExpression':
                return '[]';

            default:
                return 'undefined';
        }
    }

    renderNode(node, preDeclared, options = {}) {
        const source = this.analyzer.getSource();
        const declaredVariables = this.analyzer.declaredVariables;

        const sideEffectPolicy = options.disallowSideEffectInitializers;

        const sideEffectMode =
            typeof sideEffectPolicy === 'object' && sideEffectPolicy !== null
                ? sideEffectPolicy.mode ?? 'strict'
                : 'strict';

        const canDisallow = Boolean(sideEffectPolicy);

        const assignmentTarget =
            node.type === 'AssignmentExpression'
                ? node
                : node.type === 'ExpressionStatement' &&
                    node.expression.type === 'AssignmentExpression'
                    ? node.expression
                    : null;

        const init =
            assignmentTarget && assignmentTarget.operator === '='
                ? assignmentTarget.right
                : node.type === 'VariableDeclarator'
                    ? node.init
                    : null;

        const forceRemove =
            canDisallow &&
            init &&
            !this.isSafeInitializer(init, sideEffectMode);

        const initializerFallback = this.getInitializerFallback(init);

        let initSource = initializerFallback;

        if (!forceRemove && init) {
            if (
                !preDeclared &&
                init.type === 'Identifier' &&
                !declaredVariables.has(init.name)
            ) {
                initSource = initializerFallback;
            } else {
                const left = assignmentTarget?.left;

                const isPrototypeAlias =
                    init.type === 'MemberExpression' &&
                    !init.computed &&
                    init.property.type === 'Identifier' &&
                    init.property.name === 'prototype';

                if (!isPrototypeAlias && left?.type === 'MemberExpression' && init) {
                    if (
                        canDisallow &&
                        left.object.type === 'Identifier' &&
                        init.type !== 'FunctionExpression' &&
                        init.type !== 'ArrowFunctionExpression' &&
                        init.type !== 'LogicalExpression' &&
                        init.type !== 'ClassExpression'
                    ) {
                        return `${indent}// Skipped ${memberToString(left, source)} assignment.`;
                    }
                }

                initSource =
                    extractNodeSource(init, source)
                        ?.trim()
                        .replace(/;\s*$/, '') ||
                    'undefined // [JsExtractor] Failed to extract initializer source.';
            }
        }

        if (
            !forceRemove &&
            init &&
            init.type === 'SequenceExpression' &&
            !initSource.startsWith('(')
        ) {
            initSource = `(${initSource})`;
        }

        const idName =
            node.type === 'VariableDeclarator' && node.id.type === 'Identifier'
                ? node.id.name
                : assignmentTarget && assignmentTarget.left.type === 'Identifier'
                    ? assignmentTarget.left.name
                    : assignmentTarget?.type === 'AssignmentExpression'
                        ? memberToString(assignmentTarget.left, source)?.trim()
                        : 'unknown';

        const assignmentExpression = `${idName} = ${initSource};`;

        if (
            node.type === 'VariableDeclarator' &&
            node.init &&
            !preDeclared
        ) {
            return `${indent}var ${assignmentExpression}`;
        }

        return `${indent}${assignmentExpression}`;
    }

    buildScript(config) {
        const {
            maxDepth = Infinity,
            forceVarPredeclaration = false,
            exportRawValues = false,
            rawValueOnly: skipEmitFor = []
        } = config;

        const extractions = this.analyzer.getExtractedMatches();

        const seen = new Set(
            extractions.map((extraction) => extraction.metadata?.name || '')
        );

        const snippets = [];
        const predeclaredVarSet = new Set();
        const exported = new Map();
        const exportedRawValues = {};

        const registerPredeclaredVar = (name) => {
            if (!name || name.includes('.')) {
                return;
            }

            predeclaredVarSet.add(name);
        };

        const visit = (metadata, depth = 0, whitelistedDep) => {
            if (!metadata || depth > maxDepth) {
                return;
            }

            for (const dependency of metadata.dependencies) {
                if (whitelistedDep && whitelistedDep !== dependency) {
                    if (!seen.has(whitelistedDep)) {
                        continue;
                    }

                    whitelistedDep = undefined;
                }

                if (seen.has(dependency)) {
                    continue;
                }

                seen.add(dependency);

                const dependencyMetadata =
                    this.analyzer.declaredVariables.get(dependency);

                if (!dependencyMetadata) {
                    continue;
                }

                const shouldPredeclare =
                    forceVarPredeclaration ||
                    dependencyMetadata.predeclared;

                if (shouldPredeclare) {
                    registerPredeclaredVar(dependency);
                }

                visit(
                    dependencyMetadata,
                    depth + 1,
                    whitelistedDep
                );

                snippets.push(
                    this.renderNode(
                        dependencyMetadata.node,
                        shouldPredeclare,
                        config
                    )
                );

                if (dependencyMetadata.prototypeAliases.size > 0) {
                    for (const [, aliasMembers] of dependencyMetadata.prototypeAliases) {
                        for (const member of aliasMembers) {
                            visit(member, depth);

                            snippets.push(
                                this.renderNode(
                                    member.node,
                                    shouldPredeclare,
                                    config
                                )
                            );
                        }
                    }
                }
            }
        };

        for (const extraction of extractions) {
            const friendlyName = extraction.config.friendlyName;

            const shouldSkip =
                friendlyName &&
                skipEmitFor.includes(friendlyName);

            if (extraction.metadata) {
                if (!shouldSkip) {
                    snippets.push(
                        `${indent}//#region --- start [${friendlyName || 'Unknown'}] ---`
                    );
                }

                const shouldPredeclare =
                    (
                        forceVarPredeclaration ||
                        extraction.metadata.predeclared
                    ) &&
                    !shouldSkip;

                const onlyProcessMatchContext =
                    extraction.config.onlyProcessMatchContext;

                if (shouldPredeclare) {
                    registerPredeclaredVar(extraction.metadata.name);
                }

                if (extraction.config.collectDependencies && !shouldSkip) {
                    let whitelistedDep;

                    const matchContextNode = extraction.matchContext;

                    if (
                        matchContextNode?.type === 'NewExpression' &&
                        onlyProcessMatchContext
                    ) {
                        if (matchContextNode.callee.type === 'Identifier') {
                            whitelistedDep = matchContextNode.callee.name;
                        } else if (
                            matchContextNode.callee.type === 'MemberExpression'
                        ) {
                            whitelistedDep =
                                memberToString(
                                    matchContextNode.callee,
                                    this.analyzer.getSource()
                                ) || undefined;
                        }
                    }

                    visit(
                        extraction.metadata,
                        undefined,
                        whitelistedDep
                    );
                }

                if (extraction.matchContext && friendlyName) {
                    exported.set(
                        friendlyName,
                        extraction.matchContext
                    );

                    if (exportRawValues) {
                        const context = extraction.matchContext;
                        const source = this.analyzer.getSource();

                        let rawValue = null;

                        if (context.type === 'Property') {
                            rawValue = extractNodeSource(
                                context.value,
                                source
                            );
                        } else if (context.type === 'Identifier') {
                            rawValue = context.name;
                        } else {
                            rawValue = extractNodeSource(
                                context,
                                source
                            );
                        }

                        exportedRawValues[friendlyName] = rawValue;
                    }
                }

                if (!shouldSkip) {
                    if (!onlyProcessMatchContext) {
                        snippets.push(
                            this.renderNode(
                                extraction.metadata.node,
                                shouldPredeclare,
                                config
                            )
                        );
                    }

                    snippets.push(
                        `${indent}//#endregion --- end [${friendlyName || 'Unknown'}] ---\n`
                    );
                }
            }
        }

        const output = [];

        output.push("const __jsExtractorGlobal = typeof globalThis !== 'undefined' ? globalThis :");
        output.push(`${indent}typeof self !== 'undefined' ? self :`);
        output.push(`${indent}typeof window !== 'undefined' ? window :`);
        output.push(`${indent}typeof global !== 'undefined' ? global : {};\n`);
        output.push(`const exportedVars = (function(${this.analyzer.iifeParamName}) {`);
        output.push(`${indent}const window = typeof __jsExtractorGlobal.window !== 'undefined' ? __jsExtractorGlobal.window : Object.create(null);`);
        output.push(`${indent}const document = typeof __jsExtractorGlobal.document !== 'undefined' ? __jsExtractorGlobal.document : {};`);
        output.push(`${indent}const self = typeof __jsExtractorGlobal.self !== 'undefined' ? __jsExtractorGlobal.self : window;\n`);

        if (predeclaredVarSet.size > 0) {
            output.push(`${indent}var ${Array.from(predeclaredVarSet).join(', ')};\n`);
        }

        output.push(snippets.join('\n'));

        const exportedVars = [];

        for (const [friendlyName, node] of exported) {
            let currentFunctionNode = null;

            if (node.type === 'Identifier') {
                const declaration = this.analyzer.declaredVariables.get(node.name);

                if (
                    declaration?.node?.type === 'VariableDeclarator' &&
                    declaration.node.init?.type === 'FunctionExpression'
                ) {
                    currentFunctionNode = declaration.node;
                }
            } else if (
                node.type === 'CallExpression' ||
                node.type === 'NewExpression' ||
                node.type === 'VariableDeclarator'
            ) {
                currentFunctionNode = node;
            }

            if (currentFunctionNode) {
                const wrapper = createWrapperFunction(
                    this.analyzer,
                    friendlyName,
                    currentFunctionNode
                );

                if (wrapper) {
                    output.push(`${wrapper}\n`);
                    exportedVars.push(friendlyName);
                }
            }
        }

        if (exportRawValues) {
            const rawJson = JSON.stringify(
                exportedRawValues,
                null,
                indent.length
            );

            const rawJsonLines = rawJson.split('\n');

            const formattedRawJson = `${rawJsonLines[0]}\n${rawJsonLines.slice(1).map((line) => indent + line).join('\n')}`;

            output.push(`${indent}const rawValues = ${formattedRawJson};\n`);

            exportedVars.push('rawValues');
        }

        output.push(`${indent}return { ${exportedVars.join(', ')} };`);
        output.push('})({});\n');

        return {
            output: output.join('\n'),
            exported: exportedVars,
            exportedRawValues: exportRawValues
                ? exportedRawValues
                : undefined
        };
    }
}

export {
    JsAnalyzer,
    JsExtractor,
    WALK_STOP,
    createWrapperFunction,
    extractNodeSource,
    getNodeSourceRange,
    indent,
    jsBuiltIns,
    memberBaseName,
    memberToString,
    walkAst,
    nsigMatcher,
    timestampMatcher
};