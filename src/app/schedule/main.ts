// 排服事表工作台進入點：把 <App /> 掛載到 #app。
import { mountApp } from './app';

const root = document.getElementById('app');
if (root) mountApp(root);
