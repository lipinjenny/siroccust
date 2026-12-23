/**
 * materials.js
 * Material shader factory and debug materials.
 *
 * Shader instances are created after the WebGL canvas exists (setup/draw),
 * because baseMaterialShader() requires the p5 renderer.
 */

const MATERIALS = Object.create(null);

const MATERIAL_BATCH_LAYER_NAMES = [
  'shell',
  'scutesV2',
  'warts',
  'scutes',
  'crystals',
  'techFlakes'
];

// p5 prefixes every hook shader with #define VERTEX_SHADER / FRAGMENT_SHADER.
// GLSL ES 300 has no `varying`; OUT/IN continue to work in both WebGL 1 and 2.
const OBJ_POS_DECLARATIONS = `
#ifdef VERTEX_SHADER
OUT vec3 vObjPos;
#else
IN vec3 vObjPos;
#endif
`;

// View-space position captured after the model/view transform.
// getCameraInputs receives view-space coordinates, so pixel-space
// V = normalize(-vViewPos) is already in the same space as the normal.
const VIEW_POS_DECLARATIONS = `
#ifdef VERTEX_SHADER
OUT vec3 vViewPos;
#else
IN vec3 vViewPos;
#endif
`;

// Raw aVertexColor attribute, independent of p5's uUseVertexColor.
// Used to verify that the buffer is uploaded even when
// vertexColors.isDefault = true.
const RAW_COLOR_DECLARATIONS = `
#ifdef VERTEX_SHADER
OUT vec4 vRawVertexColor;
#else
IN vec4 vRawVertexColor;
#endif
`;

/**
 * Create one independent material shader for a layer.
 *
 * @param {string} name Layer/material name.
 * @param {Object} options
 * @param {string} [options.declarations] Shared GLSL declarations.
 * @param {Object} [options.uniforms] p5 hook uniforms, e.g. {'float time': () => millis()}.
 * @param {Object} [options.hooks] GLSL hook key -> GLSL implementation string.
 * @returns {p5.Shader}
 */
function makeMaterial(name, { declarations = '', uniforms = {}, hooks = {} } = {}) {
  if (typeof baseMaterialShader !== 'function') {
    throw new Error('makeMaterial() requires a p5 WEBGL canvas');
  }
  if (!name) {
    throw new Error('makeMaterial() requires a material name');
  }

  const shader = baseMaterialShader().modify({
    declarations,
    uniforms,
    ...hooks
  });

  MATERIALS[name] = shader;
  return shader;
}

/**
 * Debug UV material for the shell layer.
 * Color is (uv.x, uv.y, 0); lighting is left to the base material shader.
 *
 * @param {string} [name]
 * @returns {p5.Shader}
 */
function makeDebugUVMaterial(name = 'debugUV') {
  return makeMaterial(name, {
    declarations: OBJ_POS_DECLARATIONS,
    uniforms: {
      'float uTime': 0.0,
      'float uSeed': 0.0,
      'float uEnergy': 1.0
    },
    hooks: {
      'Vertex getObjectInputs': `(Vertex inputs) {
        vObjPos = inputs.position;
        return inputs;
      }`,
      'Inputs getPixelInputs': `(Inputs inputs) {
        float objSpaceRead = clamp(vObjPos.z, 0.0, 0.0);
        inputs.color = vec4(inputs.texCoord.x, inputs.texCoord.y, objSpaceRead, inputs.color.a);
        return inputs;
      }`
    }
  });
}

/**
 * Debug material for the texCoord channel.
 * The final pixel is (texCoord.x, texCoord.y, 0, 1) with no lighting.
 *
 * @param {string} [name]
 * @returns {p5.Shader}
 */
function makeDebugTexCoordMaterial(name = 'debugTexCoord') {
  return makeMaterial(name, {
    uniforms: {
      'float uTime': 0.0
    },
    hooks: {
      'vec4 getFinalColor': `(vec4 color, vec2 texCoord) {
        return vec4(texCoord.x, texCoord.y, 0.0, 1.0);
      }`
    }
  });
}

/**
 * Debug material for the Vertex.color channel (p5 vColor).
 * The final pixel is the interpolated vertex color with no lighting.
 *
 * @param {string} [name]
 * @returns {p5.Shader}
 */
function makeDebugVertexColorMaterial(name = 'debugVertexColor') {
  return makeMaterial(name, {
    uniforms: {
      'float uTime': 0.0
    },
    hooks: {
      'vec4 getFinalColor': `(vec4 color, vec2 texCoord) {
        return vec4(vColor.rgb, 1.0);
      }`
    }
  });
}

/**
 * Debug material for the raw aVertexColor attribute.
 * Unlike makeDebugVertexColorMaterial(), this bypasses uUseVertexColor,
 * so it still reads the uploaded buffer when vertexColors.isDefault=true.
 *
 * @param {string} [name]
 * @returns {p5.Shader}
 */
function makeDebugRawVertexColorMaterial(name = 'debugRawVertexColor') {
  return makeMaterial(name, {
    declarations: RAW_COLOR_DECLARATIONS,
    uniforms: {
      'float uTime': 0.0
    },
    hooks: {
      'Vertex getCameraInputs': `(Vertex inputs) {
        vRawVertexColor = aVertexColor;
        return inputs;
      }`,
      'vec4 getFinalColor': `(vec4 color, vec2 texCoord) {
        return vec4(vRawVertexColor.rgb, 1.0);
      }`
    }
  });
}

/**
 * Fresnel debug material.
 * Stores view-space position in getCameraInputs, then evaluates
 * pow(1 - max(dot(N, V), 0), 3) at the pixel stage.
 *
 * @param {string} [name]
 * @returns {p5.Shader}
 */
function makeFresnelMaterial(name = 'debugFresnel') {
  return makeMaterial(name, {
    declarations: VIEW_POS_DECLARATIONS,
    uniforms: {
      'float uTime': 0.0
    },
    hooks: {
      'Vertex getCameraInputs': `(Vertex inputs) {
        vViewPos = inputs.position;
        return inputs;
      }`,
      'vec4 getFinalColor': `(vec4 color, vec2 texCoord) {
        vec3 N = normalize(vNormal);
        vec3 V = normalize(-vViewPos);
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
        return vec4(vec3(fresnel), 1.0);
      }`
    }
  });
}

/**
 * Precision probe for a data channel.
 * Outputs fract(value * uScale). If the varying is quantized so that
 * value * uScale is integral everywhere, the result is black.
 *
 * @param {string} [name]
 * @param {'texCoord'|'color'} [channel]
 * @param {number} [scale]
 * @returns {p5.Shader}
 */
function makeDebugPrecisionMaterial(name = 'debugPrecision', channel = 'texCoord', scale = 255.0) {
  const source = channel === 'color' ? 'vColor.r' : 'texCoord.x';
  return makeMaterial(name, {
    uniforms: {
      'float uScale': scale
    },
    hooks: {
      'vec4 getFinalColor': `(vec4 color, vec2 texCoord) {
        float m = ${source} * uScale;
        float f = fract(m);
        return vec4(f, f, f, 1.0);
      }`
    }
  });
}

/**
 * Create one independent debug material per batch layer.
 *
 * @param {string[]} [layers]
 * @returns {Object<string, p5.Shader>}
 */
function makeDebugBatchMaterials(layers = MATERIAL_BATCH_LAYER_NAMES) {
  const out = Object.create(null);
  for (const layer of layers) {
    out[layer] = makeDebugUVMaterial(`debugUV:${layer}`);
  }
  return out;
}

if (typeof window !== 'undefined') {
  window.MATERIALS = MATERIALS;
  window.MATERIAL_BATCH_LAYER_NAMES = MATERIAL_BATCH_LAYER_NAMES;
  window.OBJ_POS_DECLARATIONS = OBJ_POS_DECLARATIONS;
  window.VIEW_POS_DECLARATIONS = VIEW_POS_DECLARATIONS;
  window.RAW_COLOR_DECLARATIONS = RAW_COLOR_DECLARATIONS;
  window.makeMaterial = makeMaterial;
  window.makeDebugUVMaterial = makeDebugUVMaterial;
  window.makeDebugTexCoordMaterial = makeDebugTexCoordMaterial;
  window.makeDebugVertexColorMaterial = makeDebugVertexColorMaterial;
  window.makeDebugRawVertexColorMaterial = makeDebugRawVertexColorMaterial;
  window.makeFresnelMaterial = makeFresnelMaterial;
  window.makeDebugPrecisionMaterial = makeDebugPrecisionMaterial;
  window.makeDebugBatchMaterials = makeDebugBatchMaterials;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    MATERIALS,
    MATERIAL_BATCH_LAYER_NAMES,
    OBJ_POS_DECLARATIONS,
    VIEW_POS_DECLARATIONS,
    RAW_COLOR_DECLARATIONS,
    makeMaterial,
    makeDebugUVMaterial,
    makeDebugTexCoordMaterial,
    makeDebugVertexColorMaterial,
    makeDebugRawVertexColorMaterial,
    makeFresnelMaterial,
    makeDebugPrecisionMaterial,
    makeDebugBatchMaterials
  };
}
