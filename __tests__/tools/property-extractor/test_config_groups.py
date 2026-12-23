"""
Cluster properties can be declared in src/v/config/configuration.{h,cc} or,
grouped by subsystem, in files such as storage_config.{h,cc}. A group's
properties take a `store` argument where those in configuration.cc take
`*this`.
"""

import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '../../../tools/property-extractor'))

from property_extractor import CLUSTER_CONFIG_PATTERN, add_config_scope
from type_definition_extractor import TypeDefinitionExtractor


class TestClusterConfigFiles(unittest.TestCase):
    def test_scope_follows_the_file(self):
        scopes = {
            'src/v/config/configuration.cc': 'cluster',
            'src/v/config/storage_config.cc': 'cluster',
            'src/v/config/cloud_storage_client_config.cc': 'cluster',
            'src/v/config/node_config.cc': 'broker',
            'src/v/config/validators.cc': None,
        }
        properties = {path: {'defined_in': path} for path in scopes}
        add_config_scope(properties)
        self.assertEqual({k: v['config_scope'] for k, v in properties.items()}, scopes)

    def test_absolute_paths_match(self):
        self.assertTrue(CLUSTER_CONFIG_PATTERN.search('/tmp/redpanda/src/v/config/raft_config.cc'))
        self.assertFalse(CLUSTER_CONFIG_PATTERN.search('/tmp/redpanda/src/v/config/node_config.cc'))


class TestForwardDeclaredEnum(unittest.TestCase):
    def test_is_not_read_as_a_class(self):
        with tempfile.TemporaryDirectory() as tmp:
            header = Path(tmp) / 'config' / 'a.h'
            header.parent.mkdir()
            header.write_text(
                'namespace cloud_io {\nenum class policy_type : uint8_t;\n}\n'
                'namespace config {\nstruct s {\n    int x;\n};\n}\n'
            )
            definitions = TypeDefinitionExtractor(tmp).extract_all_definitions()
        self.assertFalse([name for name in definitions if 'policy_type' in name])
        self.assertTrue([name for name in definitions if name.endswith('s')])


if __name__ == '__main__':
    unittest.main()
