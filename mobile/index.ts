import 'react-native-gesture-handler';
import { registerRootComponent } from 'expo';
import { registerBackgroundPushHandlers } from './src/services/pushNotifications';

import App from './App';

registerBackgroundPushHandlers();
registerRootComponent(App);
