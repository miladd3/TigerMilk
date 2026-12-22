import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import '@fontsource-variable/atkinson-hyperlegible-next'
import '@fontsource-variable/atkinson-hyperlegible-mono'
import '@/assets/tokens.css'
import '@/assets/base.css'

createApp(App).use(router).mount('#app')
