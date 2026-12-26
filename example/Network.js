import React, {useEffect, useState} from 'react';
import {Button, Text, View} from 'react-native';

export default function Network() {
  const [items, setItems] = useState(null);
  async function load() {
    setItems(null);
    try {
      const response = await fetch('https://example.test/items');
      if (!response.ok) throw Error('Unavailable');
      setItems(await response.json());
    } catch {
      setItems(false);
    }
  }
  useEffect(() => { load(); }, []);
  return <View>{items === null ? <Text>Loading</Text> : items === false ?
    <Button title="Retry" testID="retry" onPress={load}/> :
    items.map(item => <Text key={item}>{item}</Text>)}</View>;
}
