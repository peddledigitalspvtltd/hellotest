const { normalizeDataOptions } = require('@hellotest/platform/backend/src/utils/scopedTestData');
const { normalizeParameterLayer } = require('@hellotest/platform/backend/src/utils/stepParameterResolution');

const patchKeys = ['expected_revision', 'parameter_values', 'test_data_options', 'test_data_set_ids'];
const dataOptionKeys = ['override_shared_sections', 'parameter_overrides', 'private_parameter_names'];
const isObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const invalid = message => Object.assign(new Error(message), { statusCode: 422, code: 'AUTOMATION_RECORDER_CASE_DATA_INVALID' });

function normalizeRecorderCaseData(input) {
  if (input === undefined) return undefined;
  if (!isObject(input) || Object.keys(input).some(key => !patchKeys.includes(key))
    || !Number.isSafeInteger(input.expected_revision) || input.expected_revision < 1) {
    throw invalid('Include the current automation case revision when saving recorded case data.');
  }
  const { expected_revision, parameter_values, test_data_options, test_data_set_ids } = input;
  if (parameter_values !== undefined && (!isObject(parameter_values)
    || Object.entries(parameter_values).some(([name, value]) => !name.trim() || typeof value !== 'string'))) {
    throw invalid('Test Params must contain named text values.');
  }
  if (test_data_set_ids !== undefined && (!Array.isArray(test_data_set_ids) || test_data_set_ids.length > 1
    || test_data_set_ids.some(id => typeof id !== 'string' || !/^[\w-]{1,160}$/.test(id)))) {
    throw invalid('Choose one Test Data Set for this automation case.');
  }
  if (test_data_options !== undefined) {
    if (!isObject(test_data_options) || Object.keys(test_data_options).some(key => !dataOptionKeys.includes(key))) {
      throw invalid('Choose supported automation case data settings.');
    }
    normalizeDataOptions(test_data_options, 'sections');
  }
  if (parameter_values === undefined && test_data_set_ids === undefined && !Object.keys(test_data_options || {}).length) return undefined;
  return {
    expected_revision,
    ...(parameter_values !== undefined ? { parameter_values: normalizeParameterLayer(parameter_values, 't') } : {}),
    ...(test_data_options !== undefined ? { test_data_options } : {}),
    ...(test_data_set_ids !== undefined ? { test_data_set_ids } : {})
  };
}

function recorderCaseDataPatch(testCase, data) {
  if (!data) return undefined;
  const options = normalizeDataOptions(testCase.test_data_options || {}, 'sections');
  const changes = data.test_data_options || {};
  return {
    ...data,
    test_data_options: normalizeDataOptions({ ...options, ...changes,
      private_parameter_names: [...new Set([...(options.private_parameter_names || []), ...(changes.private_parameter_names || [])])]
    }, 'sections')
  };
}

module.exports = { normalizeRecorderCaseData, recorderCaseDataPatch };
